"""
Agente: Comisiones de delivery (prioridad media)

Analiza cuánto deja realmente cada plataforma de delivery después
de descontar su comisión. Compara el precio de venta local contra
el precio en plataforma y la comisión aplicada.

Entradas:
- sales con platform != 'local' y unit_price (precio en plataforma)
- dishes.price (precio de venta local, referencia)

Salida: margen real por plataforma y alertas si la comisión
se come demasiado margen.
"""

from collections import defaultdict

from base import BaseAgent, main


class ComisionesDeliveryAgent(BaseAgent):
    AGENT_NAME = "comisiones_delivery"
    VERSION = "1.0"

    # Comisión máxima aceptable antes de alertar (%)
    COMISION_MAXIMA = 30.0

    def run(self):
        # Ventas por plataforma (excluye local)
        ventas = self.query("""
            SELECT
                s.platform,
                SUM(s.quantity) AS unidades,
                SUM(s.quantity * s.unit_price) AS ingreso_bruto
            FROM sales s
            WHERE s.platform != 'local'
            GROUP BY s.platform
        """)

        if not ventas:
            return self.build_output(
                resumen="No hay ventas por plataformas de delivery",
                hallazgos=[],
                estado="ok"
            )

        # Costo de los platos vendidos por plataforma
        costos = self.query("""
            SELECT
                s.platform,
                SUM(r.quantity * i.price) AS costo_total
            FROM sales s
            JOIN recipes r ON r.dish_id = s.dish_id
            JOIN ingredients i ON i.id = r.ingredient_id
            WHERE s.platform != 'local'
            GROUP BY s.platform
        """)

        costo_por_plataforma = {row["platform"]: row["costo_total"] or 0 for row in costos}

        hallazgos = []
        alertas = 0

        for row in ventas:
            plataforma = row["platform"]
            ingreso = row["ingreso_bruto"] or 0
            costo = costo_por_plataforma.get(plataforma, 0)
            margen = ingreso - costo
            margen_pct = (margen / ingreso * 100) if ingreso > 0 else 0

            # Estimar comisión implícita: compara precio local vs plataforma
            comision_estimada = self._comision_estimada(plataforma)

            hallazgos.append({
                "tipo": "resumen",
                "plataforma": plataforma,
                "detalle": (
                    f"{row['unidades']} uds, ingreso ${ingreso:.2f}, "
                    f"costo ${costo:.2f}, margen ${margen:.2f} ({margen_pct:.0f}%)"
                ),
                "comision_estimada_pct": comision_estimada,
                "fuente": "ventas+recetas"
            })

            if comision_estimada > self.COMISION_MAXIMA:
                alertas += 1
                hallazgos.append({
                    "tipo": "alerta",
                    "plataforma": plataforma,
                    "detalle": (
                        f"Comisión estimada {comision_estimada:.0f}% "
                        f"supera el máximo de {self.COMISION_MAXIMA:.0f}%"
                    ),
                    "fuente": "precios_plataforma"
                })

        resumen = (
            f"{len(ventas)} plataforma(s) analizada(s), "
            f"{alertas} con comisión alta"
        )
        estado = "warning" if alertas else "ok"

        return self.build_output(
            resumen=resumen,
            hallazgos=hallazgos,
            estado=estado
        )

    def _comision_estimada(self, plataforma: str) -> float:
        """
        Estima la comisión de la plataforma comparando el precio
        de venta local con el precio cobrado en la plataforma.
        """
        resultado = self.query_one("""
            SELECT
                AVG((s.unit_price - d.price) / s.unit_price * 100) AS comision
            FROM sales s
            JOIN dishes d ON d.id = s.dish_id
            WHERE s.platform = ?
        """, (plataforma,))

        if not resultado or resultado["comision"] is None:
            return 0.0
        return max(0.0, resultado["comision"])


if __name__ == "__main__":
    main(ComisionesDeliveryAgent)