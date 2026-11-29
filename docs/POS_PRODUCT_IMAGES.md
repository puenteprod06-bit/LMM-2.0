# Imágenes automáticas de productos en Venta

Las imágenes de `public/assets/productos/` se asignan automáticamente según la **subcategoría** del producto y, como respaldo, según variantes de su nombre. No hace falta subir la imagen en el formulario de cada producto.

## Prioridad de resolución

1. Imagen personalizada del producto (`image_url`).
2. Imagen cargada específicamente en la subcategoría.
3. **Imagen fija por subcategoría** (`simple`/`doble` en hamburguesas; `grande`/`chica` en pizzas).
4. Coincidencia automática por variantes del nombre.
5. Imagen heredada de la categoría.
6. Logo del negocio subido por el usuario, **atenuado** (`opacity: .24`, `object-fit: contain`). Si todavía no hay logo, se usa `public/assets/default-product.png` con el mismo tratamiento atenuado.

El logo atenuado solo aparece cuando no hay ninguna imagen de producto, subcategoría, categoría ni nombre. Las imágenes reales de los productos siguen llenando el cuadro con `object-fit: cover`.

## Subcategorías reconocidas

La comparación ignora mayúsculas, acentos y puntuación. Se tiene en cuenta el nombre de la subcategoría y el de su categoría padre.

| Categoría / subcategoría | Imagen |
|---|---|
| Hamburguesa → `simple`, `sencilla`, `clásica`, `normal`, `individual` | `hamburguesa-simple.jpg` |
| Hamburguesa → `doble`, `dos carnes` | `hamburguesa-doble.jpg` |
| Pizza → `grande`, `familiar`, `kilo` | `Pizza-grande.jpg` |
| Pizza → `chica`, `pequeña`, `mini` | `Pizza-chica.jpg` |

## Variantes del nombre (respaldo)

| Archivo | Variantes reconocidas |
|---|---|
| `hamburguesa-doble.jpg` | hamburguesa doble, hamburguesa doble carne, hamburguesa de doble carne, doble hamburguesa, doble carne, hamburguesa doble cheddar, hamburguesa doble bacon, hamburguesa doble queso, hamburguesa 2 carne, hamburguesa dos carnes, hamburguesa clásica doble |
| `hamburguesa-simple.jpg` | hamburguesa simple, hamburguesa sencilla, hamburguesa clásica, hamburguesa clásica simple, hamburguesa normal, hamburguesa individual, hamburguesa 1 carne, hamburguesa una carne, hamburguesa común |
| `Pizza-grande.jpg` | pizza grande, pizza familiar, pizza grande familiar, pizza 1 kilo, pizza kilo, pizza grande kilo, pizza grande 1 kilo |
| `Pizza-chica.jpg` | pizza chica, pizza pequeña, pizza pequeño, pizza individual, pizza mini, pizza, pizza chica personal |

## Productos eliminados

El Punto de Venta filtra `deleted` en `getPOSItems()` y en las funciones de agregado al carrito. Un producto eliminado deja de mostrarse en la grilla y en la búsqueda aunque quede una copia vieja en el estado local.

## Notas

- Los productos actuales `METALICA SIMPLE` y `METALICA DOBLE` usan sus subcategorías `simple` y `doble`.
- Las pizzas con subcategoría `grande` o `chica` usan su imagen correspondiente automáticamente.
- Un producto sin imagen y sin logo cargado muestra el placeholder por defecto atenuado.
- Las imágenes se sirven desde `/assets/productos/...` y ocupan el 50% de la card con `object-fit: cover`.
- Evidencia de la validación sintética: `docs/POS_PRODUCT_IMAGES_VALIDATION.json`.
