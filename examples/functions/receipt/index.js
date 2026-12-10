exports.handler = (event) => ({
  ...event,
  receiptSent: true,
  trace: [...event.trace, "receipt"],
});
