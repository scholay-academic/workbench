// engine.stop: the engine stops itself through its catalogue, and asks first while work runs or others are connected.
import test from "node:test";
import assert from "node:assert/strict";
import type { Host } from "../../packages/engine/catalogue.ts";
import { engineFixture } from "../helpers.ts";

/** A host that may or may not answer a confirmation, as the door-1 connection `connection`. */
function host(answer: boolean | null, connection = "me") {
  const asked: any[] = [];
  const h: Host = {
    connection,
    has: (fn) => fn === "confirm" && answer !== null,
    request: async <T>(_fn: string, params: Record<string, unknown>) => {
      asked.push(params);
      return answer as T;
    },
  };
  return { h, asked };
}

test("engine.stop stops at once when nothing runs and no one else is connected", async () => {
  const f = await engineFixture("scholay-stop-");
  try {
    const stops: string[] = [];
    // An engine not run by its process cannot be stopped through its door.
    await assert.rejects(f.call("engine.stop", {}, host(null).h), /not stopped through its door/);
    f.engine.requestStop = (why) => stops.push(why);
    f.engine.openConnections = () => [{ id: "me", name: "scholay-cli", held: true }];
    const quiet = host(null);
    assert.deepEqual(await f.call("engine.stop", {}, quiet.h), { stopping: true });
    assert.deepEqual(stops, ["engine.stop"]);
    assert.equal(quiet.asked.length, 0);
    assert.equal(f.engine.catalogue.get("engine.stop").policy, "never");
  } finally {
    await f.close();
  }
});

test("engine.stop asks a person while a build runs or another client is connected, and refuses without a way to ask", async () => {
  const f = await engineFixture("scholay-stop-busy-");
  try {
    const stops: string[] = [];
    f.engine.requestStop = (why) => stops.push(why);

    // A build is running: no way to ask is a refusal; a no is a cancellation; a yes stops.
    f.engine.outputs.busy = () => true;
    await assert.rejects(f.call("engine.stop", {}, host(null).h), (e: any) => e.code === "refused" && /person's confirmation/.test(e.message));
    const no = host(false);
    await assert.rejects(f.call("engine.stop", {}, no.h), (e: any) => e.code === "cancelled");
    assert.match(no.asked[0].detail, /will be interrupted/);
    assert.deepEqual(stops, []);
    const yes = host(true);
    await f.call("engine.stop", {}, yes.h);
    assert.deepEqual(stops, ["engine.stop"]);

    // Nothing runs, but the plugin is connected besides the caller.
    f.engine.outputs.busy = () => false;
    f.engine.openConnections = () => [
      { id: "me", name: "scholay-cli", held: true },
      { id: "other", name: "obsidian", held: true },
      { id: "calls", name: "http", held: false },
    ];
    await assert.rejects(f.call("engine.stop", {}, host(null).h), /person's confirmation/);
    const asked = host(true);
    await f.call("engine.stop", {}, asked.h);
    assert.match(asked.asked[0].detail, /lose their engine/);
    assert.deepEqual(asked.asked[0].vars, { names: "obsidian" });
    assert.deepEqual(stops, ["engine.stop", "engine.stop"]);
  } finally {
    await f.close();
  }
});
