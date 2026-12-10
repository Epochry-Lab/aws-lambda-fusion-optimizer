exports.handler = async (event, context) => ({
  ...event,
  requestId: context.requestId,
  trace: [...(event.trace ?? []), "validate"],
});
