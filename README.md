# Chatbot de tienda

[![CI](https://github.com/NicolasTobar95/chatbot-tienda/actions/workflows/ci.yml/badge.svg)](https://github.com/NicolasTobar95/chatbot-tienda/actions/workflows/ci.yml)

Asistente de ventas con IA para una tienda de componentes. Busca en el catálogo, recomienda según el presupuesto y llena el carrito, todo desde la conversación.

![El asistente muestra tarjetas gráficas y agrega la más barata al carrito](docs/capturas/conversacion.webp)

**[Ver el proyecto en mi portafolio](https://portfolio-218.pages.dev/proyectos/chatbot-tienda/)** · **[Cómo funciona por dentro](docs/como-funciona.md)** · **[Probar la demo](#probar-la-demo)**

> **In short:** an AI sales assistant for a PC parts store. The model never answers prices or stock from memory: it calls tools that query the database, and the results appear as product cards inside the chat. It runs locally with no accounts or API keys. The docs are in Spanish.

## Qué hace

Es el chat de una tienda de componentes de computador. La persona escribe lo que necesita, como se lo diría a un vendedor, y el asistente busca productos, los compara, arma un PC según el presupuesto, prepara el carrito, informa el estado de un pedido o deriva el caso a una persona.

Los precios y el stock salen siempre de la base de datos de la tienda, no de la memoria de la IA. Algunos ejemplos de lo que se le puede pedir:

| La persona escribe… | El asistente… |
|---|---|
| "Muéstrame tarjetas gráficas" | Busca en el catálogo y muestra fichas con precio y stock |
| "Ayúdame a armar un PC con $950.000" | Propone los componentes según el presupuesto |
| "Agrega el más barato" | Lo pone en el carrito |
| "¿Cómo va mi pedido 1024?" | Consulta el estado del pedido |
| "¿Cuánto cuesta el envío?" | Responde con las políticas de la tienda |
| "Quiero hablar con una persona" | Registra el caso con un resumen para el equipo |

También recuerda las conversaciones anteriores, que se pueden renombrar y fijar.

| Arma un PC según el presupuesto | Prepara el carrito |
|---|---|
| ![Un PC armado según el presupuesto](docs/capturas/pc.webp) | ![Carrito preparado desde el chat](docs/capturas/carrito.webp) |

| Informa el estado de un pedido | En el celular |
|---|---|
| ![Consulta de un pedido](docs/capturas/pedido.webp) | <img src="docs/capturas/celular.webp" alt="El chat en un celular, con una ficha y respuestas rápidas" width="220"> |

Los productos y pedidos son inventados.

## Cómo está hecho

Es un proyecto propio, de demostración, que abarca la interfaz, la API, la base de datos y las pruebas.

**Tecnologías:** Astro, React 19, TypeScript, Vercel AI SDK, Gemini, Supabase (PostgreSQL), Zod, Tailwind CSS 4 y Vitest.

```mermaid
flowchart LR
  P["Persona"] --> C["Chat<br/>React"]
  C --> A["API<br/>valida y prepara"]
  A --> M["Modelo<br/>Gemini"]
  M -->|"pide una herramienta"| H["15 herramientas<br/>buscar, comparar, cotizar…"]
  H --> B[("Base de datos<br/>Supabase")]
  H -->|"resultado"| M
  H -->|"fichas"| C
  M -->|"texto, a medida<br/>que se escribe"| C
```

El modelo decide **qué** consultar; el código decide **cómo** y con qué límites.

## Decisiones que vale la pena mirar

Para empezar por un solo archivo, [`store-agent.ts`](src/lib/store-agent.ts) define las 15 herramientas que puede usar el modelo.

| Problema | Solución | Código |
|---|---|---|
| Un modelo puede inventar precios o productos | Los datos salen solo de las herramientas, y se eliminan las fichas de productos que ninguna herramienta devolvió | [`store-agent.ts`](src/lib/store-agent.ts) · [`gateway.ts`](src/lib/gateway.ts) |
| No basta con pedirle al modelo que cumpla las reglas | Stock, presupuesto y máximo de 5 opciones también se aplican en el código | [`recommendation-rules.ts`](src/lib/recommendation-rules.ts) |
| Clasificar cada mensaje con IA sumaba de 2 a 37 segundos | Se reemplazó por reglas de texto que tardan milisegundos | [`intent.ts`](src/lib/intent.ts) |
| El bot y los botones cambian el mismo carrito | El bot guarda el carrito solo si él lo cambió en ese turno | [`gateway.ts`](src/lib/gateway.ts) |
| Mostrar el proyecto no debería exigir cuentas ni gastar en IA | La demo reemplaza solo la base y el modelo; todo lo demás es el mismo código | [`src/demo`](src/demo) |

El porqué de cada una está en [Cómo funciona](docs/como-funciona.md).

## Probar la demo

Necesitas Node 22.12 o posterior y pnpm.

```bash
pnpm install
pnpm dev        # http://localhost:4321
```

No necesita base de datos ni claves. Las respuestas salen de reglas locales en vez de IA, y los chats se borran al apagar el servidor.

Prueba con "Ayúdame a armar un PC para jugar con $950.000", "agrega el más barato" o "¿cómo va mi pedido 1024?".

## Pruebas

```bash
pnpm typecheck  # tipos
pnpm test:run   # 902 pruebas
pnpm build
```

Cubren la lógica, la API con sus errores y los componentes. Ninguna llama a servicios reales.

[GitHub Actions](.github/workflows/ci.yml) repite los tres pasos en cada cambio.

## Carpetas

```
src/pages/api/    la API: chat, carrito, conversaciones, mensajes y productos
src/lib/          la lógica: intención, contexto, herramientas, reglas y sesiones
src/components/   la interfaz del chat, las fichas y el carrito
src/demo/         la base y el modelo simulados
supabase/         las migraciones de la base de datos
tests/            pruebas unitarias, de integración y de componentes
```

## Usarlo con servicios reales

Copia `.env.example` como `.env`, pon tus propias claves con `MODO=real`, aplica `supabase/migrations` y usa `pnpm dev`. Sin `MODO=real`, la app nunca se conecta a una cuenta. Antes, lee los [límites conocidos](docs/como-funciona.md#límites-conocidos).

## Licencia

Todos los derechos reservados. El código se muestra como parte de mi portafolio; ver [`LICENSE`](LICENSE).

Hecho por Nicolás Tobar · [Portafolio](https://portfolio-218.pages.dev/) · [GitHub](https://github.com/NicolasTobar95)
