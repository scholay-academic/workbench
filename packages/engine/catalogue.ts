import { z } from "zod/v4";
import { OperationError } from "./errors.ts";
import { guardHost } from "./kernel/open-guard.ts";
import { hostFunctionNames, type HostFunctionName } from "../protocol/wire.ts";

/**
 * The operation catalogue (plan, 4.2). Every capability is declared here once:
 * its name, one input and one output schema used by every door, its class, the
 * records it can create or change, the agent policy and the host functions it
 * may ask for. An operation that is not in the catalogue cannot be reached.
 */
export type OperationClass = "query" | "edit" | "act";
export type AgentPolicy = "free" | "confirm" | "never";
/** The host functions, as the protocol states them (`packages/protocol/wire.ts`). */
export const hostFunctions = hostFunctionNames;
export type HostFunction = HostFunctionName;

/** What the client that made a call can do for the engine. */
export interface Host {
  /** The door-1 connection that made the call, when the call came through door 1. */
  readonly connection?: string;
  has(fn: HostFunction): boolean;
  request<T = unknown>(fn: HostFunction, params: Record<string, unknown>): Promise<T>;
}

export type Caller = "interface" | "agent" | "test";
export type CallContext<E> = { engine: E; host: Host; caller: Caller };

export type Operation<E, I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> = {
  name: string;
  class: OperationClass;
  summary: string;
  input: I;
  output: O;
  /** Kinds of record the operation can create or change. Empty for a query. */
  effects: string[];
  policy: AgentPolicy;
  host: HostFunction[];
  run: (ctx: CallContext<E>, input: z.infer<I>) => Promise<z.infer<O>> | z.infer<O>;
  /**
   * For an operation put to a person before an agent's call runs (policy
   * `confirm`): what it will do, said once here for every shell to show.
   */
  ask?: (engine: E, input: z.infer<I>) => Promise<Said> | Said;
};

/**
 * What a person is asked, in their words: an English sentence the interface
 * translates (with its vars), and the things it names, shown as they are
 * (paths, titles, keys).
 */
export type Said = { text: string; vars?: Record<string, string | number>; items?: string[] };

export function operation<E, I extends z.ZodType, O extends z.ZodType>(
  op: Operation<E, I, O>,
): Operation<E, I, O> {
  return op;
}

const namePattern = /^[a-z]+(\.[a-z][a-zA-Z]*)+$/;

export class Catalogue<E> {
  private ops = new Map<string, Operation<E, any, any>>();
  constructor(ops: Operation<E, any, any>[]) {
    for (const op of ops) {
      if (!namePattern.test(op.name)) throw new Error(`Bad operation name: ${op.name}`);
      if (this.ops.has(op.name)) throw new Error(`Operation declared twice: ${op.name}`);
      if (op.class === "query" && op.effects.length)
        throw new Error(`A query cannot have effects: ${op.name}`);
      this.ops.set(op.name, op);
    }
  }

  has(name: string) {
    return this.ops.has(name);
  }

  get(name: string) {
    const op = this.ops.get(name);
    if (!op) throw new OperationError("not_found", `There is no operation ${name}`);
    return op;
  }

  /** Call an operation by name: the input is checked against its schema, and so is the output. */
  async call(name: string, raw: unknown, ctx: CallContext<E>) {
    const op = this.get(name);
    if (ctx.caller === "agent" && op.policy === "never")
      throw new OperationError("refused", `${name} is not available to an assistant`);
    const parsed = op.input.safeParse(raw ?? {});
    if (!parsed.success)
      throw new OperationError("invalid_input", z.prettifyError(parsed.error), {
        issues: parsed.error.issues,
      });
    // The one point where open and reveal are refused for a program, whichever operation asks (kernel/open-guard.ts).
    const out = await op.run({ ...ctx, host: guardHost(ctx.host) }, parsed.data);
    const checked = op.output.safeParse(out);
    if (!checked.success)
      throw new OperationError(
        "internal",
        `${name} returned a result that does not match its schema: ${z.prettifyError(checked.error)}`,
      );
    return checked.data;
  }

  /** The catalogue as data: what door 1 lists, what door 3 will turn into tools, and the reference documentation. */
  describe() {
    return [...this.ops.values()].map((op) => ({
      name: op.name,
      class: op.class,
      summary: op.summary,
      effects: op.effects,
      policy: op.policy,
      host: op.host,
      input: z.toJSONSchema(op.input, { unrepresentable: "any" }),
      output: z.toJSONSchema(op.output, { unrepresentable: "any" }),
    }));
  }
}
