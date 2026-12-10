exports.handler = async (event) => ({
  ...event,
  charged: true,
  trace: [...event.trace, "charge"],
});
