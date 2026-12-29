import type { PrismaClient } from "@prisma/client";
import { TODAY, describe, morningQueue, parseChange, transition } from "../shared/rules";
import type { Desk } from "../shared/rules";

export class MissingOrder extends Error {}
export class Conflict extends Error {}

export async function desk(db: PrismaClient): Promise<Desk> {
  const all = await db.order.findMany({ orderBy: { reference: "asc" } });
  const groups = new Map<string, string[]>();
  function key(o: typeof all[number]) {
    return JSON.stringify([o.email, o.service, o.receivedOn]);
  }
  for (const order of all) {
    const group = groups.get(key(order)) ?? [];
    group.push(order.reference);
    groups.set(key(order), group);
  }
  const orders = all.map(row => {
    const { email, ...order } = row;
    const similar = (groups.get(key(row)) ?? []).filter(ref => ref !== order.reference);
    return { ...describe(order), similar };
  });
  return { orders, today: TODAY, queue: morningQueue(orders) };
}

export async function changeOrder(db: PrismaClient, reference: string, body: unknown) {
  const change = parseChange(body);
  // A stale tab must never advance twice, even after a hold/resume round trip.
  return db.$transaction(async tx => {
    const order = await tx.order.findUnique({ where: { reference } });
    if (!order) throw new MissingOrder();
    if (order.version !== change.version) throw new Conflict();
    const patch = transition(order, change);
    const result = await tx.order.updateMany({
      where: { reference, version: change.version },
      data: { ...patch, stageSince: TODAY, version: { increment: 1 } }
    });
    if (result.count !== 1) throw new Conflict();
    await tx.change.create({
      data: {
        reference, actor: change.actor, before: order.stage, after: patch.stage,
        reason: patch.holdReason, workDate: TODAY
      }
    });
    return { reference, stage: patch.stage, version: order.version + 1 };
  });
}
