// Preloaded (NODE_OPTIONS) by the servers of the end to end tests, never by
// production. The container has no public address, and the guard against
// requests to private ones stays on: 127.0.0.2, where the fake networks
// listen, plays the part of the internet. 127.0.0.1 and everything else keep
// being private.
const net = require('node:net');

const check = net.BlockList.prototype.check;
net.BlockList.prototype.check = function (address, family) {
  return address === '127.0.0.2' ? false : check.call(this, address, family);
};
