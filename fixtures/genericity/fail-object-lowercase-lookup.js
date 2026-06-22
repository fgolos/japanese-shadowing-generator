"use strict";
const handler = () => true;
const LOOKUP = { sns: handler, chatgpt: handler };
module.exports = LOOKUP;
