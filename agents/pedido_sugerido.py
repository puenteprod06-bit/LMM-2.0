"""
Agente: Pedido sugerido (prioridad alta)

Compara el stock actual de cada insumo con su mínimo y con lo que
haría falta para cubrir las ventas del último período. Genera una
lista de compras agrupada por proveedor.

Entradas:
- inventory (cantidad, mínimo)
- recipes (consumo por plato)
- sales (período de cobertura, por defecto 7 días)
- suppliers (products: JSON con lista de insumos que provee)

Salida: hallazgos con los insumos a pedir, agrupados por proveedor.
"""

import json
from collections import defaultdict

from base import BaseAgent, main


class PedidoSugeridoAgent(BaseAgent):
    AGENT_NAME = "pedido_sugerido"
    VERSION = "1.0"

    # Días de ventas hacia atrás para estimar el consumo
    DIAS_COBERTURA = 7

    def run(self):
        # Insumos que están en o por debajo del mínimo
        stock_bajo = self.query("""
            SELECT
                i.id,
                i.name,
                i.unit,
                i.price,
                inv.quantity,
                inv.min_quantity
            FROM inventory inv
            JOIN ingredients i ON i.id = inv.ingredient_id
            WHERE inv.quantity <= inv.min_quantity
            ORDER BY i.name
        """)

        if not stock_bajo:
            return self.build_output(
                resumen="No hay insumos bajo mínimo; no hace falta pedir",
                hallazgos=[],
                estado="ok"
            )

        # Consumo estimado por insumo según las ventas del período
        consumo = self._consumo_estimado()

        # Proveedores: insumo -> nombre_proveedor
        proveedor_por_insumo = self._mapa_proveedores()

        # Calcular faltante total: mínimo actual + consumo estimado - stock actual
        hallazgos = []
        # Acumular por ingrediente (usar id como clave para evitar duplicados)
        faltante_por_ingrediente = {}

        for item in stock_bajo:
            ing_id = item["id"]
            # Stock actual
            stock_actual = item["quantity"] or 0
            # Mínimo requerido
            min_required = item["min_quantity"] or 0
            # Consumo estimado durante el período de cobertura
            consumo_estimado = consumo.get(ing_id, 0.0)
            # Faltante total = (mínimo - stock actual) + consumo estimado
            faltante_total = max(0, min_required - stock_actual + consumo_estimado)

            if faltante_total <= 0:
                # Ya cubre el mínimo e incluso el consumo estimado
                continue

            # Acumular en lugar de crear nuevo entry
            if ing_id in faltante_por_ingrediente:
                faltante_por_ingrediente[ing_id]["cantidad"] += faltante_total
                faltante_por_ingrediente[ing_id]["costo_estimado"] += faltante_total * item["price"]
            else:
                proveedor = proveedor_por_insumo.get(ing_id, "Sin proveedor asignado")
                faltante_por_ingrediente[ing_id] = {
                    "insumo": item["name"],
                    "cantidad": round(faltante_total, 2),
                    "unidad": item["unit"],
                    "costo_estimado": round(faltante_total * item["price"], 2),
                    "stock_actual": round(stock_actual, 2),
                    "minimo": round(min_required, 2),
                    "consumo_estimado": round(consumo_estimado, 2),
                    "proveedor": proveedor,
                    "fuente": "inventario+ventas+recetas"
                }

        # Formatear salida por proveedor (agrupar los items acumulados)
        por_proveedor = defaultdict(list)
        for ing_id, info in faltante_por_ingrediente.items():
            por_proveedor[info["proveedor"]].append({
                "insumo": info["insumo"],
                "cantidad": info["cantidad"],
                "unidad": info["unidad"],
                "costo_estimado": info["costo_estimado"],
                "stock_actual": info["stock_actual"],
                "minimo": info["minimo"],
                "consumo_estimado": info["consumo_estimado"]
            })

        for proveedor, items in sorted(por_proveedor.items()):
            total = sum(x["costo_estimado"] for x in items)
            detalle = ", ".join(
                f"{x['cantidad']} {x['unidad']} de {x['insumo']}" for x in items
            )
            hallazgos.append({
                "tipo": "pedido",
                "proveedor": proveedor,
                "detalle": detalle,
                "items": items,
                "costo_estimado": round(total, 2),
                "fuente": "inventario+ventas+recetas"
            })

        total_general = sum(h["costo_estimado"] for h in hallazgos if h.get("tipo") == "pedido")
        resumen = (
            f"{len(stock_bajo)} insumos bajo mínimo, "
            f"pedido sugerido por {len(hallazgos)} proveedor(es), "
            f"costo estimado ${total_general:.2f}"
        )

        return self.build_output(
            resumen=resumen,
            hallazgos=hallazgos,
            estado="warning" if hallazgos else "ok"
        )

    def _consumo_estimado(self) -> dict:
        """Estima el consumo por insumo según las ventas de los últimos días."""
        consumo = defaultdict(float)
        ventas = self.query("""
            SELECT r.ingredient_id, SUM(s.quantity * r.quantity) AS cantidad
            FROM sales s
            JOIN recipes r ON r.dish_id = s.dish_id
            WHERE date(s.sale_date) >= date('now', ?)
            GROUP BY r.ingredient_id
        """, (f"-{self.DIAS_COBERTURA} days",))

        for row in ventas:
            consumo[row["ingredient_id"]] = row["cantidad"] or 0.0
        return consumo

    def _mapa_proveedores(self) -> dict:
        """Devuelve {ingredient_id: nombre_proveedor} desde suppliers.products."""
        mapa = {}
        for sup in self.query("SELECT id, name, products FROM suppliers"):
            if not sup["products"]:
                continue
            try:
                productos = json.loads(sup["products"])
            except (json.JSONDecodeError, TypeError):
                continue
            for ing_id in productos:
                mapa[int(ing_id)] = sup["name"]
        return mapa


if __name__ == "__main__":
    main(PedidoSugeridoAgent)