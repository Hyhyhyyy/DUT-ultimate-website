"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const client = require("@cloudbase/node-sdk").init({
  env: process.env.TCB_ENV, accessKey: process.env.PUBLISH_KEY,
});
const auth = client.auth({ persistence: "none" });

(async () => {
  const { data, error } = await auth.signInWithPassword({
    username: "frisbee_admin", password: workerData,
  });
  const authorized = !error && data?.user?.id === process.env.ADMIN_UID;
  if (authorized) await auth.signOut();
  parentPort.postMessage(authorized);
})().catch(() => parentPort.postMessage(false)).finally(() => process.exit());
