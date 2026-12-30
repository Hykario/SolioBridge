// Run only as the unprivileged manager's child, with an inherited private IPC channel.
import {bridge} from "./bridge.mjs";
if (!process.send) process.exit(1);
process.umask(0o077);
let instance, done = false;
let queue = Promise.resolve();
function shutdown() {
  if (done) return;
  done = true;
  queue.then(() => instance?.node.close()).then(() => process.exit(0), () => process.exit(1));
}
process.on("disconnect", shutdown);
process.on("SIGTERM", shutdown);
function send(event) {
  if (!done && process.connected) process.send(event);
}
process.on("message", data => {
  if (done) return;
  queue = queue.then(async () => {
    if (!instance) instance = await bridge({...data, send});
    else await instance.report(data.id, data.value);
  }).catch(() => process.exit(1));
});
