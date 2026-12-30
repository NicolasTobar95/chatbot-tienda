# Cómo funciona el chatbot

Resumen de toda la lógica, con enlaces al código. Se lee en unos ocho minutos.

1. [El recorrido de un mensaje](#el-recorrido-de-un-mensaje)
2. [Detectar la intención](#detectar-la-intención)
3. [Lo que recibe el modelo](#lo-que-recibe-el-modelo)
4. [Las herramientas](#las-herramientas)
5. [Reglas de recomendación](#reglas-de-recomendación)
6. [Del texto a las fichas](#del-texto-a-las-fichas)
7. [El carrito](#el-carrito)
8. [Conversaciones y memoria](#conversaciones-y-memoria)
9. [La demo](#la-demo)
10. [Seguridad](#seguridad)
11. [Cuando algo falla](#cuando-algo-falla)
12. [Cómo se prueba](#cómo-se-prueba)
13. [Límites conocidos](#límites-conocidos)
14. [Cómo leer los comentarios del código](#cómo-leer-los-comentarios-del-código)

## El recorrido de un mensaje

```mermaid
sequenceDiagram
  participant P as Persona
  participant A as API del chat
  participant M as Modelo
  participant B as Base de datos
  P->>A: "Muéstrame memorias RAM"
  A->>A: Valida el mensaje y busca la conversación
  A->>B: Lee historial, estado, reglas y preferencias
  A->>A: Detecta la intención y arma las instrucciones
  A->>M: Instrucciones, mensajes y herramientas
  M->>A: Usa buscar_productos
  A->>B: Consulta el catálogo
  A-->>P: Fichas de los productos
  A->>M: Resultado de la búsqueda
  M-->>P: Texto, a medida que se escribe
  A->>B: Guarda la respuesta y el estado
```

El trabajo se reparte en tres archivos:

| Archivo | De qué se ocupa |
|---|---|
| [`api/chat.ts`](../src/pages/api/chat.ts) | Recibe la petición, valida, transmite la respuesta y traduce los errores |
| [`gateway.ts`](../src/lib/gateway.ts) | Prepara el turno y guarda lo que pasó |
| [`store-agent.ts`](../src/lib/store-agent.ts) | Define las herramientas que el modelo puede usar |

El modelo puede usar varias herramientas seguidas. El turno termina cuando escribe texto, o al llegar a seis pasos.

## Detectar la intención

Antes de llamar al modelo, [`intent.ts`](../src/lib/intent.ts) clasifica el mensaje en una de diez intenciones: buscar, recomendar, armar un PC, estado o detalle de un pedido, devolución, envío, políticas, hablar con una persona o general.

- **Se revisa de lo más específico a lo más general.** "Quiero devolver mi pedido" es una devolución, aunque también nombre un pedido.
- **Extrae datos útiles:** la categoría, el presupuesto o el número de pedido.
- **Entiende respuestas cortas.** Si se venía hablando de productos, "gaming" sigue siendo una búsqueda.
- **En una consulta general no se entregan herramientas**, así el modelo no busca productos cuando solo lo saludan.

La primera versión clasificaba con otra llamada a la IA. Sumaba entre 2 y 37 segundos a cada mensaje, así que se cambió por reglas de texto. Se pierde algo de precisión y se gana una respuesta mucho más rápida.

## Lo que recibe el modelo

[`context.ts`](../src/lib/context.ts) arma las instrucciones de cada turno, siempre en el mismo orden:

1. Quién es y cómo debe responder
2. La intención detectada
3. La fecha y la hora
4. Las reglas vigentes de la tienda, hasta 20
5. Las preferencias guardadas del cliente
6. Los últimos 20 mensajes
7. El estado de la conversación: en qué etapa va y qué datos ya dio

La función que une las partes, `buildSystemPrompt`, es pura: con los mismos datos entrega el mismo texto, y por eso se puede probar sin red. Las reglas de la tienda viven en la base, así que se cambian sin publicar una versión nueva.

## Las herramientas

| Grupo | Herramientas |
|---|---|
| Productos | `buscar_productos`, `get_product`, `check_stock`, `compare_products` |
| Pedidos | `get_order_status`, `get_order_details` |
| Tienda | `search_store_policies`, `calculate_quote` |
| Cliente | `get_customer_context`, `guardar_preferencia` |
| Carrito | `add_to_cart`, `remove_from_cart`, `clear_cart`, `view_cart` |
| Ayuda humana | `request_human_agent` |

Todas siguen el mismo patrón:

1. Los datos que envía el modelo se validan con Zod.
2. Se consulta la base.
3. El resultado va a dos lugares: al **modelo**, para que redacte, y a la **pantalla**, como ficha.
4. Si algo falla, casi todas devuelven un mensaje claro en vez de cortar la conversación.

**La búsqueda** tiene un paso extra. "GPU", "placa de video" y "gráfica" se traducen a la misma categoría con un diccionario, [`search-terms.ts`](../src/lib/search-terms.ts). Si buscar por texto no encuentra nada pero se reconoció la categoría, se muestra la categoría completa. La lógica está en [`products.ts`](../src/lib/products.ts).

## Reglas de recomendación

Son ocho y están en un solo archivo, [`recommendation-rules.ts`](../src/lib/recommendation-rules.ts). De ahí salen tanto las instrucciones para el modelo como los filtros del código.

| Regla | En las instrucciones | En el código |
|---|---|---|
| No ofrecer productos sin stock | Sí | Sí |
| Respetar el presupuesto indicado en la búsqueda | Sí | Sí |
| Mostrar 5 opciones como máximo | Sí | Sí |
| No inventar características | Sí | No |
| Explicar por qué se recomienda | Sí | No |

Las que se pueden comprobar con datos no dependen de que el modelo obedezca.

## Del texto a las fichas

![Fichas de productos dentro de la conversación](capturas/pc.webp)

El modelo escribe marcas dentro de su respuesta:

```
Tenemos varias opciones según tu presupuesto.
[PROD:18] Buena relación entre precio y rendimiento.
[CIERRE] ¿Buscas para 1080p o 1440p?
```

- [`parseProductMessage.ts`](../src/lib/parseProductMessage.ts) separa la introducción, cada producto y la pregunta final. La ficha se dibuja con los datos de la base, no con lo que escribió el modelo.
- Si el modelo no usa las marcas, se intenta reconocer una lista común; si tampoco se puede, se muestra el texto tal cual.
- Antes de guardar la respuesta se borran las marcas de productos que ninguna herramienta devolvió en ese turno. Sin esto, un número inventado mostraba la ficha de otro producto al reabrir el chat.
- La pregunta final se convierte en botones: "¿1080p o 1440p?" ofrece **1080p**, **1440p** y **No lo sé** ([`quick-replies.ts`](../src/lib/quick-replies.ts)).

## El carrito

![Carrito preparado desde el chat](capturas/carrito.webp)

Hay dos formas de cambiarlo, y ambas usan el mismo dato guardado en la conversación:

- **El bot**, con sus herramientas.
- **Los botones**, con [`api/cart.ts`](../src/pages/api/cart.ts), que responde rápido porque no pasa por la IA.

Eso obliga a resolver dos choques:

- **Alguien toca un botón mientras el bot responde.** El bot solo guarda el carrito si lo cambió en ese turno.
- **El bot agrega varios productos a la vez.** Cada herramienta vuelve a leer el carrito justo antes de escribir, para no borrar lo que agregó la otra.

Es un carrito de demostración: no cobra ni reserva stock.

## Conversaciones y memoria

| Qué | Cómo se identifica | Para qué |
|---|---|---|
| Conversación | Una cookie que el navegador no expone a scripts | Seguir el hilo del chat |
| Dispositivo | Un identificador al azar guardado en el navegador | Listar los chats anteriores y recordar preferencias |

El estado de cada conversación se **mezcla** con el anterior en vez de reemplazarlo: si primero se habló del presupuesto y después de la marca, se conservan los dos datos ([`conversation-state.ts`](../src/lib/conversation-state.ts)). El carrito es la excepción y siempre se reemplaza, porque mezclarlo hacía reaparecer productos quitados.

Las conversaciones con más de 30 días sin uso se archivan con una tarea diaria. No se borran.

## La demo

```mermaid
flowchart LR
  A["Toda la app"] --> Q{"MODO"}
  Q -->|"demo<br/>(por defecto)"| D["Base en memoria<br/>Modelo con reglas"]
  Q -->|"real"| R["Supabase<br/>Gemini"]
```

[`src/demo`](../src/demo) imita la forma del cliente de Supabase y la de un modelo del AI SDK. El modelo simulado **pide las mismas herramientas** que Gemini, así que la intención, las validaciones, las fichas y el carrito que ves en la demo son el código verdadero.

Lo que la demo no muestra es la capacidad de Gemini para conversar: ante una pregunta abierta, avisa que no tiene IA conectada.

## Seguridad

- **Las claves no llegan al navegador.** Los módulos que las usan lanzan un error si alguien los importa desde la interfaz.
- **Cada quien ve lo suyo.** Para leer una conversación o cambiar su carrito, debe coincidir el dispositivo o la cookie.
- **La identidad no la decide el modelo** al derivar un caso, guardar una preferencia o leer el historial del cliente: la agrega el servidor.
- **La base usa seguridad por filas**, y las consultas pasan por funciones con parámetros.
- **La tarea diaria exige una clave**, que se compara en tiempo constante.

## Cuando algo falla

| Falla | Qué pasa |
|---|---|
| No se pudo leer el historial o el estado | La conversación sigue sin ese dato |
| El modelo está saturado | Se reintenta una vez; si sigue igual, el chat pide esperar un minuto |
| Falta una clave | Error de configuración, antes de empezar a responder |
| El modelo responde vacío | La pantalla reintenta hasta 2 veces |
| No se pudo guardar la respuesta | Queda registrado; la persona ya la recibió |

El criterio es simple: lo que no es indispensable para responder no detiene la respuesta.

## Cómo se prueba

| Qué | Dónde |
|---|---|
| Lógica: intención, precios, reglas, estado | [`tests/unit`](../tests/unit) |
| API completa, con el modelo y la base simulados | [`tests/integration`](../tests/integration) |
| Chat, fichas, carrito y barra lateral | [`tests/components`](../tests/components) |

Son 902 pruebas y ninguna usa servicios reales.

## Límites conocidos

Es un proyecto de demostración. Antes de usarlo en una tienda real habría que resolver esto:

- **Pedidos sin verificación.** Se consultan solo con el número; faltaría confirmar que el pedido es de quien pregunta.
- **Panel de administración.** Solo existe la estructura: sus secciones dicen "en construcción" y sus números son de muestra. No está enlazado desde el chat.
- **Sin pagos ni reserva de stock.**

## Cómo leer los comentarios del código

Los comentarios de `src` están casi todos en inglés y explican el porqué de cada parte. En las pruebas y las migraciones quedan códigos como `EPIC2-API-001` o `Phase 5`: son los requisitos y las etapas con que se planificó el proyecto. Esos planes no están en este repositorio, y no hacen falta para entender el código.
