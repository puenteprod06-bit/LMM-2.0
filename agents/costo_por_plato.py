"""
Agente: Costo por plato (prioridad alta)

Calcula el costo y margen de cada plato del menú a partir de:
- Recetas (plato ↔ insumo ↔ cantidad)
- Precios de insumos

Emite alertas cuando el margen cae por debajo de un umbral.
"""

from base import BaseAgent, main
from collections import defaultdict


class CostoPorPlatoAgent(BaseAgent):
    AGENT_NAME = "costo_por_plato"
    VERSION = "1.0"

    # Margen mínimo aceptable (porcentaje sobre precio de venta)
    MARGEN_MINIMO = 55.0

    def run(self):
        # Obtener todos los platos activos con sus recetas
        platos = self.query("""
            SELECT
                d.id,
                d.name,
                d.price,
                SUM(r.quantity * i.price) AS costo_total
            FROM dishes d
            JOIN recipes r ON r.dish_id = d.id
            JOIN ingredients i ON i.id = r.ingredient_id
            WHERE d.active = 1
            GROUP BY d.id
            ORDER BY d.name
        """)

        if not platos:
            return self.build_output(
                resumen="No hay platos con recetas cargadas",
                hallazgos=[],
                estado="warning"
            )

        hallazgos = []
        alertas = 0
        # Tracking para el resumen general
        margenes_por_categoria = defaultdict(list)

        for plato in platos:
            costo = plato["costo_total"] or 0
            precio = plato["price"]
            margen_pct = ((precio - costo) / precio * 100) if precio > 0 else 0
            categoria = self._obtener_categoria(plato["id"]) or "sin categoría"
            margenes_por_categoria[categoria].append(margen_pct)

            if margen_pct < self.MARGEN_MINIMO:
                alertas += 1
                hallazgos.append({
                    "tipo": "alerta",
                    "plato": plato["name"],
                    "detalle": f"Margen {margen_pct:.1f}% (mínimo {self.MARGEN_MINIMO:.1f}%)",
                    "costo_total": round(costo, 2),
                    "precio_venta": round(precio, 2),
                    "fuente": "precios_insumos"
                })
            else:
                hallazgos.append({
                    "tipo": "info",
                    "plato": plato["name"],
                    "detalle": f"Margen {margen_pct:.1f}%",
                    "costo_total": round(costo, 2),
                    "precio_venta": round(precio, 2),
                    "fuente": "precios_insumos"
                })

        # Calcular estadísticas por categoría
        estadisticas_categorias = {}
        for categoria, margenes in margenes_por_categoria.items():
            if margenes:
                avg_margen = sum(margenes) / len(margenes)
                min_margen = min(margenes)
                max_margen = max(margenes)
                estadisticas_categorias[categoria] = {
                    "promedio": round(avg_margen, 1),
                    "minimo": round(min_margen, 1),
                    "maximo": round(max_margen, 1),
                    "total_platos": len(margenes)
                }

        resumen = (
            f"{len(platos)} platos analizados, "
            f"{alertas} con margen bajo"
        )

        return self.build_output(
            resumen=resumen,
            hallazgos=hallazgos,
            estado="ok" if alertas == 0 else "warning",
            metadatos=estadisticas_categorias
        )

    def _obtener_categoria(self, dish_id: int) -> str | None:
        """Obtiene la categoría de un plato por su ID."""
        fila = self.query_one(
            "SELECT category FROM dishes WHERE id = ?",
            (dish_id,)
        )
        return fila["category"] if fila else None


if __name__ == "__main__":
    main(CostoPorPlatoAgent)