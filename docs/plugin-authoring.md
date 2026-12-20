# Writing a Cog plugin

A plugin is one TypeScript or JavaScript module. Its default export has a `name`
and an `apply(ctx)` function. Cog loads it with Bun, calls `apply` once, and on
unload calls the function `apply` returns plus every `ctx.dispose` callback.

```ts
export default {
  name: 'example-hello',
  apply(ctx) {
    ctx.registerTool({
      name: 'hello_time',
      description: 'Return the current time as an ISO string.',
      parameters: { type: 'object', properties: {} },
      replay: 'safe',
      execute() {
        return { output: new Date().toISOString() };
      },
    });
  },
};
```

The workspace copy of that module is `example-hello.ts`, next to this file.

## Install and remove

- `/plugins add ./cogmem-plugins/example-hello.ts` registers the spec in
  `<dataDir>/plugins.json`; restart loads it.
- `/plugins remove <spec>` unregisters it and its tools.
- `propose_plugin` stages source in
  `<dataDir>/plugin-workspace/<name>/index.ts` and shows the owner a proposal;
  nothing loads until the owner approves.
- `/plugins` and `installed_plugins` report what actually loaded.

## The context object

| Member | Use |
| --- | --- |
| `ctx.registerTool(definition)` | Add a tool. The host whitelists it for the cage and drops it on unload. |
| `ctx.registerCommand({ name, description, handler })` | Add a slash command; `handler(args, ctx)` returns a string. |
| `ctx.provide(name, value)` | Publish a service for other plugins. Declare it in `permissions.provide` and in the plugin's `provide` array. |
| `ctx.inject(names, callback)` / `ctx.getService(name)` | Consume an existing service. `getService` also requires the name in the default export's `inject` array. |
| `ctx.on(event, handler)` | Subscribe to a bus event; returns an unsubscribe function. |
| `ctx.dispose(fn)` | Run cleanup on unload. |
| `ctx.logger` | `info`, `warn`, `error`. |
| `ctx.config` | The config object passed at registration; `/plugins add` passes `{}`. |

## Tool definition

- `name`: lowercase and unique. Any name already in your current tool list
  cannot be reused; `read`, `write`, `edit`, `bash` and `http_request` are
  reserved even when absent.
- `description`: one line the model reads before choosing the tool.
- `parameters`: JSON Schema for the arguments.
- `replay`: `'safe'` only when repeating the call is harmless (a pure read);
  otherwise omit it.
- `execute({ args, toolCallId, signal })`: return `{ output }`, a string, or
  `{ output, isError: true }`. Throw only for a real bug; report expected
  failures in the output.

The tool name is how the model calls it; the plugin name is the module identity.

## Permissions and lifecycle

A proposal declares `permissions = { provide: [], inject: [], data: [] }`.

- `provide` names services the plugin publishes. Never put a `tool:` entry
  there; tools exist only through `ctx.registerTool`.
- `inject` names services that must already exist. A self-written proposal may
  only inject a non-core service that another plugin provides, so it is normally
  empty. Core services such as `kernel`, `memory`, `shell`, `cage` and `trace`
  cannot be injected by a self-written plugin.
- `data` is a short human description of the data the plugin touches.

Plugins run inside the resident process and have the same file and network
access as Cog. The static scan is a hint, not a sandbox. Approve only source you
understand, and remove it with `/plugins remove <spec>`.

A plugin cannot take a core command name, an already-registered tool name, or a
builtin plugin name. Check with `installed_plugins` and `plugin_proposal_status`
rather than memory.
