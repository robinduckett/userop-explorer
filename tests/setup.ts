import { beforeEach, vi } from "vitest";
import { mockFetch, resetMockNet } from "./mock-net.ts";

vi.stubGlobal("fetch", mockFetch);

beforeEach(() => {
  resetMockNet();
});
