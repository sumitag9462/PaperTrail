import { createApp } from "./app";
import { openDatabase } from "./db";

const db = await openDatabase("prisma/papertrail.db");
const port = Number(process.env.PORT ?? 3000);
const customerPort = Number(process.env.CUSTOMER_PORT ?? 3001);
const internal = createApp(db, true).listen(port, "127.0.0.1", () => {
  console.log("Operations   http://127.0.0.1:" + port);
});
const external = createApp(db, false).listen(customerPort, "127.0.0.1", () => {
  console.log("Customers    http://127.0.0.1:" + customerPort + "/track");
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    internal.close();
    external.close();
    void db.$disconnect();
  });
}
