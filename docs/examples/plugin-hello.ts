export default {
  name: 'example-hello',
  apply(ctx) {
    ctx.registerTool({
      name: 'hello_time',
      description: 'Return the current local time as an ISO string.',
      parameters: { type: 'object', properties: {} },
      replay: 'safe',
      execute() {
        return { output: new Date().toISOString() };
      },
    });
  },
};
