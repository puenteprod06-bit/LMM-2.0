# Agentes de La Mente Maestra

Scripts Python que leen la SQLite local y emiten un JSON con formato estándar:

```json
{
  "agente": "demanda",
  "version": "1.0",
  "generado": "...",
  "resumen": "...",
  "hallazgos": [],
  "estado": "ok"
}
```

## Agentes

| Archivo | Agente | Qué hace |
| --- | --- | --- |
| `pedido_sugerido.py` | `pedido_sugerido` | Insumos bajo mínimo + consumo estimado, agrupado por proveedor. |
| `costo_por_plato.py` | `costo_por_plato` | Costo y margen por plato a partir de recetas. |
| `demanda.py` | `demanda` | Proyección de platos por día de la semana. |
| `turnos.py` | `turnos` | Propuesta de turnos según demanda y personal. |
| `comisiones_delivery.py` | `comisiones_delivery` | Margen real por plataforma de delivery. |
| `reputacion.py` | `reputacion` | Placeholder Premium (no llama a Google). |

## Ejecución

```bash
python agents/demanda.py --db "ruta/a/database.sqlite"
python agents/demanda.py --db "ruta/a/database.sqlite" --verbose
```

`base.py` crea vistas `TEMP` que adaptan el esquema real de La Mente Maestra
(`orders`, `order_items`, `menu_items`, `menu_ingredients`, `inventory`,
`employees`) a los nombres que usan los agentes (`sales`, `dishes`,
`ingredients`, `recipes`, `suppliers`, `staff`, `calendar_events`).
No escriben en la base: solo leen.

Configuración opcional en la tabla `integrations`:

- `agents.holidays`: JSON con fechas `YYYY-MM-DD`.
- `agents.suppliers`: JSON con objetos `{id, name, products}`, donde
  `products` es un array de ids de insumos.

Si no hay configuración, los agentes funcionan igual con valores vacíos.
