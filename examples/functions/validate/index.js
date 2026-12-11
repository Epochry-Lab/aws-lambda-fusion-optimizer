const { appendValidationTrace } = require("./trace-helper");

exports.handler = async (event, context) => ({
  ...event,
  requestId: context.requestId,
  trace: appendValidationTrace(event.trace),
});
