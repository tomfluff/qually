// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// What comes back when it is not an answer: each ending says what happened, and
// one the API billed for carries its usage to the log.
import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiError, aiBusy, callJson } from "./openai";
import { useAiRun, type RunSpec } from "../components/useAiRun";
import { useStore } from "../state/store";

afterEach(() => vi.unstubAllGlobals());

const mem = () => ({ getItem: () => null, setItem: () => {}, removeItem: () => {}, length: 0, key: () => null });
const usage = { input_tokens: 1000, output_tokens: 100 };
const message = (content: unknown[]) => [{ type: "reasoning" }, { type: "message", content }];
const body = (b: unknown, status = 200) => () => Promise.resolve(new Response(typeof b === "string" ? b : JSON.stringify(b), { status }));
const call = (reply: () => Promise<Response>) => {
  vi.stubGlobal("fetch", vi.fn(reply));
  return callJson({ key: "sk-x", model: "gpt-5.6-luna", system: "s", user: "u", schemaName: "n", schema: {} })
    .then(() => { throw new Error("should not resolve"); }, (e: unknown) => e as AiError);
};

const billed: [string, unknown, RegExp][] = [
  ["a refusal", { usage, output: message([{ type: "refusal", refusal: "I can't help with that." }]) }, /declined.*I can't help with that/],
  ["an answer cut off at the length limit", { usage, status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
    output: message([{ type: "output_text", text: '{"flags":[{"line' }]) }, /cut off/],
  ["an answer stopped by the content filter", { usage, status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [] }, /content filter/],
  ["a 200 that failed", { usage, status: "failed", error: { code: "server_error", message: "The model overloaded." }, output: [] }, /The model overloaded/],
  ["JSON that is not an object", { usage, output: message([{ type: "output_text", text: "null" }]) }, /answer couldn't be read/],
];
it.each(billed)("%s says so, and carries what it cost", async (_name, b, says) => {
  const e = await call(body(b));
  expect(e).toBeInstanceOf(AiError);
  expect(e.message).toMatch(says);
  expect(e.usage).toMatchObject({ inTok: 1000, outTok: 100 });
  expect(aiBusy()).toBe(false);
});

// A list that is missing is not a list that is empty: "Nothing found" was said of
// an answer nobody could read, and a scan's lines were marked as scanned.
const LIST = { type: "object", required: ["flags"], properties: { flags: { type: "array", items: {
  type: "object", required: ["line_id", "quote"], properties: { line_id: { type: "integer" }, quote: { type: "string" } } } } } };
it.each([
  ["no list at all", { foo: 1 }], ["words where the list belongs", { flags: "none" }],
  ["a null in the list", { flags: [null] }], ["a field of the wrong type", { flags: [{ line_id: 1, quote: 42 }] }],
])("valid JSON of the wrong shape is a failed answer that carries its cost: %s", async (_name, answer) => {
  vi.stubGlobal("fetch", vi.fn(body({ usage, output: message([{ type: "output_text", text: JSON.stringify(answer) }]) })));
  const e = await callJson({ key: "k", model: "gpt-5.6-luna", system: "s", user: "u", schemaName: "n", schema: LIST })
    .then(() => null, (x: unknown) => x as AiError);
  expect(e?.message).toMatch(/not in the form asked for/);
  expect(e?.usage).toMatchObject({ inTok: 1000, outTok: 100 });
});
it.each([[{ flags: [] }], [{ flags: [{ line_id: 1, quote: "x", extra: true }] }]])("an answer in the shape asked for is let through", async (answer) => {
  vi.stubGlobal("fetch", vi.fn(body({ usage, output: message([{ type: "output_text", text: JSON.stringify(answer) }]) })));
  expect((await callJson({ key: "k", model: "gpt-5.6-luna", system: "s", user: "u", schemaName: "n", schema: LIST })).data).toEqual(answer);
});

it("an answer that cannot be read is worded for the researcher, not as a parser error", async () => {
  expect(await call(body("<html>proxy</html>"))).toBeInstanceOf(AiError);
  const dropped = await call(() => Promise.resolve(new Response(new ReadableStream({ start: (c) => c.error(new TypeError("network error")) }))));
  expect(dropped).toBeInstanceOf(AiError);
  // Stop while the answer is still arriving is a stop, not a failure
  const stopped = await call(() => Promise.resolve(new Response(new ReadableStream({ start: (c) => c.error(new DOMException("x", "AbortError")) }))));
  expect(stopped.name).toBe("AbortError");
});

it("names a server error even when the reply says nothing (HTTP/2 has no status text)", async () => {
  expect((await call(body("<html></html>", 503))).message).toMatch(/OpenAI.*503/);
  expect((await call(body({ error: { message: "Too many tokens" } }, 400))).message).toBe("Too many tokens");
  expect((await call(body("", 401))).message).toMatch(/rejected your key/);
  expect((await call(body("", 429))).message).toMatch(/too many at once/);
});

it("a refused answer is logged as failed with the cost the API reported, and the receipt counts it", async () => {
  vi.stubGlobal("sessionStorage", mem());
  vi.stubGlobal("localStorage", mem());
  useStore.setState({ aiLog: [] });
  vi.stubGlobal("fetch", vi.fn(body(billed[0][1])));
  let run: ReturnType<typeof useAiRun> | undefined;
  renderToStaticMarkup(createElement(() => { run = useAiRun(); return null; }));
  const spec: RunSpec = {
    requests: 1, fingerprint: () => "",
    call: () => ({ model: "gpt-5.6-luna", task: "suggest", pid: "P", lines: 1, redactions: 0 }),
    send: async () => { await callJson({ key: "k", model: "gpt-5.6-luna", system: "", user: "", schemaName: "n", schema: {} }); throw new Error("no"); },
  };
  run!.start(spec);
  await vi.waitFor(() => expect(useStore.getState().aiLog).toHaveLength(1));
  expect(useStore.getState().aiLog[0]).toMatchObject({ outcome: "failed", inTok: 1000, outTok: 100, costUsd: 0.0016 });
});
