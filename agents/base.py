"""
La Mente Maestra — Clase base para agentes.

Todos los agentes heredan de esta clase. Proporciona:
- Conexión a SQLite
- Formato estándar de salida JSON
- Manejo de errores
- Argumentos de línea de comandos (--db, --verbose)
"""

import argparse
import json
import sqlite3
import sys
from datetime import datetime, timezone


class BaseAgent:
    """Clase base para todos los agentes de La Mente Maestra."""

    # Los agentes hijos sobrescriben estos atributos
    AGENT_NAME = "base"
    VERSION = "1.0"

    def __init__(self, db_path: str, verbose: bool = False):
        self.db_path = db_path
        self.verbose = verbose
        self.conn = None

    def connect(self):
        """Abre la conexión a la base de datos SQLite."""
        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self._install_lmm_compat()

    def _install_lmm_compat(self):
        """
        Expone el esquema de La Mente Maestra con los nombres que esperan
        los agentes. Solo crea objetos TEMP: no modifica la base real.
        Si la base ya tiene las tablas del esquema original, no hace nada.
        """
        if self.query_one(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sales'"
        ):
            return

        self.conn.executescript(
            """
            CREATE TEMP VIEW dishes AS
              SELECT id, name, price, available AS active, catId AS category
              FROM main.menu_items
              WHERE COALESCE(deleted, 0) = 0;

            CREATE TEMP VIEW ingredients AS
              SELECT id, name, unit, cost AS price
              FROM main.inventory
              WHERE COALESCE(deleted, 0) = 0;

            CREATE TEMP VIEW recipes AS
              SELECT menu_item_id AS dish_id,
                     inv_id AS ingredient_id,
                     qty AS quantity
              FROM main.menu_ingredients;

            CREATE TEMP VIEW inventory AS
              SELECT id AS ingredient_id,
                     stock AS quantity,
                     minStock AS min_quantity
              FROM main.inventory
              WHERE COALESCE(deleted, 0) = 0;

            CREATE TEMP VIEW sales AS
              SELECT o.id AS id,
                     datetime(
                       CASE WHEN o.createdAt > 100000000000
                            THEN o.createdAt / 1000 ELSE o.createdAt END,
                       'unixepoch'
                     ) AS sale_date,
                     COALESCE(oi.menuItemId, oi.catalog_id, oi.invId) AS dish_id,
                     oi.qty AS quantity,
                     oi.price AS unit_price,
                     CASE WHEN o.type = 'delivery' THEN 'delivery' ELSE 'local' END AS platform
              FROM main.order_items oi
              JOIN main.orders o ON o.id = oi.order_id
              WHERE COALESCE(oi.deleted, 0) = 0
                AND COALESCE(o.deleted, 0) = 0
                AND o.status = 'delivered';

            CREATE TEMP VIEW staff AS
              SELECT id, name, role, active, 8 AS max_hours
              FROM main.employees
              WHERE COALESCE(deleted, 0) = 0;

            CREATE TEMP TABLE suppliers (id INTEGER, name TEXT, products TEXT);
            CREATE TEMP TABLE calendar_events (date TEXT);
            """
        )

        # Configuración opcional guardada en integrations (JSON). Si no existe
        # o es inválida, los agentes siguen funcionando con valores vacíos.
        try:
            self.conn.execute(
                """
                INSERT INTO suppliers (id, name, products)
                SELECT
                  COALESCE(CAST(json_extract(j.value, '$.id') AS INTEGER), 0),
                  COALESCE(json_extract(j.value, '$.name'), ''),
                  COALESCE(json_extract(j.value, '$.products'), '[]')
                FROM main.integrations i, json_each(i.value) j
                WHERE i.key = 'agents.suppliers'
                """
            )
            self.conn.execute(
                """
                INSERT INTO calendar_events (date)
                SELECT json_extract(j.value, '$')
                FROM main.integrations i, json_each(i.value) j
                WHERE i.key = 'agents.holidays'
                """
            )
        except Exception as exc:
            self.log(f"No se pudo cargar configuración opcional: {exc}")

    def close(self):
        """Cierra la conexión."""
        if self.conn:
            self.conn.close()

    def query(self, sql: str, params: tuple = ()) -> list:
        """Ejecuta una consulta y retorna todas las filas."""
        cur = self.conn.execute(sql, params)
        return cur.fetchall()

    def query_one(self, sql: str, params: tuple = ()):
        """Ejecuta una consulta y retorna la primera fila."""
        cur = self.conn.execute(sql, params)
        return cur.fetchone()

    def log(self, msg: str):
        """Imprime un mensaje si verbose está activo."""
        if self.verbose:
            print(f"[{self.AGENT_NAME}] {msg}", file=sys.stderr)

    def build_output(
        self,
        resumen: str,
        hallazgos: list,
        estado: str = "ok",
        metadatos: dict | None = None
    ) -> dict:
        """Construye el diccionario de salida con el formato estándar."""
        output = {
            "agente": self.AGENT_NAME,
            "version": self.VERSION,
            "generado": datetime.now(timezone.utc).isoformat(),
            "resumen": resumen,
            "hallazgos": hallazgos,
            "estado": estado
        }
        if metadatos:
            output["metadatos"] = metadatos
        return output

    def emit(self, output: dict):
        """Imprime el JSON de salida a stdout (formato estándar)."""
        print(json.dumps(output, ensure_ascii=False, indent=2))

    def run(self):
        """Método principal. Los agentes hijos deben sobrescribir esto."""
        raise NotImplementedError("Cada agente debe implementar run()")

    def __enter__(self):
        self.connect()
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.close()


def parse_args():
    """Parsea argumentos de línea de comandos comunes a todos los agentes."""
    parser = argparse.ArgumentParser(
        description="Agente de La Mente Maestra"
    )
    parser.add_argument(
        "--db",
        required=True,
        help="Ruta al archivo SQLite de la base de datos"
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Imprime mensajes de diagnóstico en stderr"
    )
    return parser.parse_args()


def main(agent_class):
    """Función auxiliar: instancia el agente, lo ejecuta y emite el resultado."""
    args = parse_args()
    try:
        with agent_class(args.db, verbose=args.verbose) as agent:
            result = agent.run()
            agent.emit(result)
    except Exception as e:
        error_output = {
            "agente": agent_class.AGENT_NAME,
            "version": agent_class.VERSION,
            "generado": datetime.now(timezone.utc).isoformat(),
            "resumen": f"Error: {str(e)}",
            "hallazgos": [],
            "estado": "error"
        }
        print(json.dumps(error_output, ensure_ascii=False, indent=2))
        sys.exit(1)