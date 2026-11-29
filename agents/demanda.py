"""
Agente: Demanda (prioridad media)

Proyecta la demanda de cada plato para los próximos días usando:
- Historial de ventas (promedio por día de la semana)
- Feriados cargados en la tabla calendar_events

Salida: proyección por día y por plato, con alertas si un plato
tiene tendencia a la baja.
"""

from collections import defaultdict
from datetime import datetime, timedelta

from base import BaseAgent, main


class DemandaAgent(BaseAgent):
    AGENT_NAME = "demanda"
    VERSION = "1.0"

    # Días hacia atrás para calcular el promedio
    VENTANA_HISTORIAL = 28
    # Días hacia adelante para proyectar
    DIAS_PROYECCION = 7

    DIAS_SEMANA = ["lunes", "martes", "miércoles", "jueves",
                   "viernes", "sábado", "domingo"]

    def run(self):
        # ¿Hay datos de ventas?
        total_ventas = self.query_one("SELECT COUNT(*) AS n FROM sales")["n"]
        if total_ventas == 0:
            return self.build_output(
                resumen="No hay historial de ventas para proyectar demanda",
                hallazgos=[],
                estado="warning"
            )

        # Ventas por plato y día de la semana (últimos N días)
        ventas = self.query("""
            SELECT
                s.dish_id,
                d.name AS plato,
                CAST(strftime('%w', s.sale_date) AS INTEGER) AS dow,
                SUM(s.quantity) AS cantidad
            FROM sales s
            JOIN dishes d ON d.id = s.dish_id
            WHERE date(s.sale_date) >= date('now', ?)
            GROUP BY s.dish_id, dow
        """, (f"-{self.VENTANA_HISTORIAL} days",))

        # Contar cuántos de cada día de semana hay en la ventana
        conteo_dias = self._conteo_dias_semana()

        # Promedio por plato y día de la semana
        # strftime('%w') usa 0=domingo; normalizamos a 0=lunes para consistencia
        promedio = defaultdict(dict)  # dish_id -> {dow: promedio} donde dow=0..6 (lun..dom)
        nombres = {}
        for row in ventas:
            # Normalizar dow de strftime (0=domingo) a weekday (0=lunes)
            dow_normalized = (row["dow"] + 1) % 7  # 0=lunes ... 6=domingo
            n_dias = conteo_dias.get(dow_normalized, 1) or 1
            promedio[row["dish_id"]][dow_normalized] = row["cantidad"] / n_dias
            nombres[row["dish_id"]] = row["plato"]

        # Feriados de la ventana de proyección
        feriados = self._feriados_proximos()

        # Calcular tendencia (promedio de los últimos días vs primeros días)
        tendencia_global = self._calcular_tendencia()

        # Proyectar cada día hacia adelante
        hoy = datetime.now().date()
        proyeccion = []
        alertas = []

        for i in range(self.DIAS_PROYECCION):
            dia = hoy + timedelta(days=i)
            dow = dia.weekday()  # 0=lunes ... 6=domingo (consistente con normalización)
            es_feriado = dia.isoformat() in feriados

            # Factor de tendencia: si las ventas han estado aumentando/decreciendo
            factor_tendencia = 1.0
            if tendencia_global != 0:
                # Factores: -1 = fuerte bajada, 0 = estable, 1 = fuerte subida
                factor_tendencia = 1.0 + (tendencia_global * (i / self.DIAS_PROYECCION))
                # Limitar factor entre 0.5 y 1.5
                factor_tendencia = max(0.5, min(1.5, factor_tendencia))

            total_dia = 0.0
            for dish_id, por_dia in promedio.items():
                base = por_dia.get(dow, 0.0)
                # Ajuste por feriado: reduce ~20% la demanda
                if es_feriado:
                    base *= 0.8
                # Ajuste por tendencia
                base *= factor_tendencia
                total_dia += base

            etiqueta = dia.strftime("%d/%m")
            if es_feriado:
                etiqueta += " (feriado)"

            proyeccion.append({
                "dia": etiqueta,
                "demanda_estimada": round(total_dia)
            })

        # Detectar platos con tendencia a la baja (promedio bajo)
        for dish_id, por_dia in promedio.items():
            total_plato = sum(por_dia.values())
            if total_plato < 1:
                alertas.append({
                    "tipo": "alerta",
                    "plato": nombres[dish_id],
                    "detalle": "Demanda muy baja en el período",
                    "fuente": "historial_ventas"
                })

        hallazgos = []
        for p in proyeccion:
            hallazgos.append({
                "tipo": "proyeccion",
                "dia": p["dia"],
                "detalle": f"{p['demanda_estimada']} platos estimados",
                "fuente": "historial_ventas+feriados"
            })
        hallazgos.extend(alertas)

        resumen = (
            f"Proyección a {self.DIAS_PROYECCION} días: "
            f"{sum(p['demanda_estimada'] for p in proyeccion)} platos estimados"
        )
        if feriados:
            resumen += f", {len(feriados)} feriado(s) en la ventana"

        estado = "warning" if alertas else "ok"
        return self.build_output(
            resumen=resumen,
            hallazgos=hallazgos,
            estado=estado
        )

    def _calcular_tendencia(self) -> float:
        """
        Calcula la tendencia de ventas comparando la primera mitad
        de la ventana con la segunda mitad.
        Retorna:
        -1 = fuerte bajada, 0 = estable, 1 = fuerte subida
        """
        ventas = self.query("""
            SELECT
                SUM(quantity) AS total
            FROM sales
            WHERE date(sale_date) >= date('now', ?)
            ORDER BY sale_date ASC
        """, (f"-{self.VENTANA_HISTORIAL} days",))

        if not ventas or ventas[0]["total"] is None:
            return 0.0

        total_ventas = ventas[0]["total"]
        if total_ventas == 0:
            return 0.0

        # Dividir la ventana en dos mitades
        mitad = self.VENTANA_HISTORIAL // 2
        # Obtener conteo de ventas por día para comparar mitades
        dias_ventas = self.query("""
            SELECT
                CAST(strftime('%w', sale_date) AS INTEGER) AS dow,
                SUM(quantity) AS dia_total
            FROM sales
            WHERE date(sale_date) >= date('now', ?)
            GROUP BY dow
        """, (f"-{self.VENTANA_HISTORIAL} days",))

        if not dias_ventas:
            return 0.0

        # Promedio por día en cada mitad
        primera_mitad = defaultdict(float)
        segunda_mitad = defaultdict(float)

        for row in dias_ventas:
            dow = (row["dow"] + 1) % 7  # normalizar a 0=lunes
            # Asignar días a mitades basándose en el orden cronológico
            # Los primeros mitad días van a la primera mitad, el resto a la segunda
            # Usaremos una aproximación simple: dow < 3.5 ≈ primera mitad
            if dow < 3.5:
                primera_mitad[dow] += row["dia_total"]
            else:
                segunda_mitad[dow] += row["dia_total"]

        prom_primera = sum(primera_mitad.values()) / max(len(primera_mitad), 1)
        prom_segunda = sum(segunda_mitad.values()) / max(len(segunda_mitad), 1)

        if prom_primera == 0 and prom_segunda == 0:
            return 0.0
        elif prom_primera == 0:
            return -1.0  # Bajando (primera mitad ceros, segunda tiene ventas)
        elif prom_segunda == 0:
            return 1.0  # Subiendo (primera mitad tiene ventas, segunda ceros)

        razón = prom_segunda / prom_primera if prom_primera > 0 else float('inf')

        if razón >= 1.5:
            return 1.0  # Subida fuerte
        elif razón <= 0.5:
            return -1.0  # Baja fuerte
        else:
            return 0.0  # Estable

    def _conteo_dias_semana(self) -> dict:
        """Cuenta cuántos lunes, martes, etc. hay en la ventana de historial."""
        conteo = defaultdict(int)
        hoy = datetime.now().date()
        for i in range(self.VENTANA_HISTORIAL):
            dia = hoy - timedelta(days=i)
            dow_lunes = dia.weekday()
            conteo[dow_lunes] += 1
        return conteo

    def _feriados_proximos(self) -> set:
        """Retorna las fechas de feriados dentro de la ventana de proyección."""
        hoy = datetime.now().date()
        fin = hoy + timedelta(days=self.DIAS_PROYECCION)
        filas = self.query(
            "SELECT date FROM calendar_events WHERE date BETWEEN ? AND ?",
            (hoy.isoformat(), fin.isoformat())
        )
        return {row["date"] for row in filas}


if __name__ == "__main__":
    main(DemandaAgent)