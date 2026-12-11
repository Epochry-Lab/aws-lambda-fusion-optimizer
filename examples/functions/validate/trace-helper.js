const { parse } = require("yaml");

exports.appendValidationTrace = (trace = []) => {
  const { marker } = parse("marker: validate");
  return [...trace, marker];
};
