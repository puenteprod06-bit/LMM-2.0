"""
Agente: Turnos (prioridad media)

Genera una propuesta de horario del personal para la próxima semana
basada en:
- Demanda proyectada por día (tabla calendar_events + ventas)
- Personal disponible y sus horas máximas

Salida: propuesta de turnos por día con el personal asignado.
"""

from collections import defaultdict
from datetime import datetime, timedelta

from base import BaseAgent, main


class TurnosAgent(BaseAgent):
    AGENT_NAME = "turnos"
    VERSION = "1.0"

    DIAS_PROYECCION = 7

    # Personal mínimo por nivel de demanda
    MINIMO_BAJO = 1
    MINIMO_MEDIO = 2
    MINIMO_ALTO = 3

    def run(self):
        # Personal activo
        personal = self.query(
            "SELECT id, name, role, max_hours FROM staff WHERE active = 1"
        )
        if not personal:
            return self.build_output(
                resumen="No hay personal cargado para armar turnos",
                hallazgos=[],
                estado="warning"
            )

        # Demanda estimada por día (reutiliza lógica simple del agente de demanda)
        demanda_por_dia = self._demanda_por_dia()

        # Armar propuesta: asignar personal según demanda de cada día
        hoy = datetime.now().date()
        hallazgos = []
        horas_asignadas = defaultdict(float)  # staff_id -> horas acumuladas
        # Rastree quién fue asignado cada día para evitar repetidos innecesarios
        asignados_por_dia = {}

        for i in range(self.DIAS_PROYECCION):
            dia = hoy + timedelta(days=i)
            demanda = demanda_por_dia.get(i, 0)
            necesarios = self._personal_necesario(demanda)

            # Seleccionar personal disponible que no exceda max_hours
            # Ordenar por horas disponibles restantes (más libres primero)
            candidatos = sorted(
                personal,
                key=lambda p: p["max_hours"] - horas_asignadas.get(p["id"], 0),
                reverse=True
            )
            # Filtrar aquellos que aún tienen espacio para al menos 1 hora
            candidatos_disponibles = [
                p for p in candidatos
                if horas_asignadas[p["id"]] < p["max_hours"]
            ]
            # Tomar los primeros `necesarios` que tengan espacio
            asignados = []
            for p in candidatos_disponibles:
                if len(asignados) >= necesarios:
                    break
                espacio_restante = p["max_hours"] - horas_asignadas[p["id"]]
                # Asignar horas parciales si es posible (mínimo 1 hora, máximo espacio)
                horas_a_asignar = min(8, espacio_restante)
                if horas_a_asignar >= 1:
                    asignados.append(p)
                    horas_asignadas[p["id"]] += horas_a_asignar

            if len(asignados) < necesarios:
                hallazgos.append({
                    "tipo": "alerta",
                    "dia": dia.strftime("%d/%m"),
                    "detalle": (
                        f"Se necesitan {necesarios} personas-horas, "
                        f"solo hay {sum(1 for p in personal if horas_asignadas[p['id']] < p['max_hours'])} disponibles"
                    ),
                    "fuente": "demanda+personal"
                })

            nombres = [p["name"] for p in asignados]
            hallazgos.append({
                "tipo": "turno",
                "dia": dia.strftime("%d/%m"),
                "detalle": ", ".join(nombres) if nombres else "Sin cobertura",
                "demanda": demanda,
                "fuente": "demanda+personal"
            })

        resumen = (
            f"Propuesta de turnos a {self.DIAS_PROYECCION} días "
            f"para {len(personal)} personas"
        )
        estado = "warning" if any(h["tipo"] == "alerta" for h in hallazgos) else "ok"

        return self.build_output(
            resumen=resumen,
            hallazgos=hallazgos,
            estado=estado
        )

    def _demanda_por_dia(self) -> dict:
        """Estima platos vendidos por día (índice 0 = hoy)."""
        ventas = self.query("""
            SELECT
                CAST(julianday(sale_date) - julianday('now') AS INTEGER) AS dia_offset,
                SUM(quantity) AS cantidad
            FROM sales
            WHERE date(sale_date) >= date('now', '-28 days')
            GROUP BY dia_offset
        """)
        # Agrupar por día de semana para proyectar
        conteo = defaultdict(int)
        hoy = datetime.now().date()
        for i in range(28):
            dia = hoy - timedelta(days=i)
            conteo[dia.weekday()] += 1

        por_dow = defaultdict(float)
        for row in ventas:
            fecha = datetime.now().date() + timedelta(days=row["dia_offset"])
            por_dow[fecha.weekday()] += row["cantidad"] or 0

        proyeccion = {}
        for i in range(self.DIAS_PROYECCION):
            dia = hoy + timedelta(days=i)
            n = conteo.get(dia.weekday(), 1) or 1
            proyeccion[i] = por_dow.get(dia.weekday(), 0) / n
        return proyeccion

    def _personal_necesario(self, demanda: float) -> int:
        if demanda >= 20:
            return self.MINIMO_ALTO
        if demanda >= 8:
            return self.MINIMO_MEDIO
        return self.MINIMO_BAJO


if __name__ == "__main__":
    main(TurnosAgent)