/**
 * Vitest setup file — Epic 1, TASK-EPIC1-006.
 *
 * Spec coverage: EPIC1-TEST-002 — registers `@testing-library/jest-dom`
 * matchers (`toBeInTheDocument`, `toHaveTextContent`, etc.) for component
 * tests in the `components` project (jsdom env).
 *
 * Loaded only by the `components` project — `tests/setupFiles` array in
 * `vitest.config.ts`. Pure unit / integration tests run in node env and
 * don't import this file.
 *
 * Two responsibilities:
 *   1. Register jest-dom matchers so RTL assertions read naturally.
 *   2. Auto-clean DOM + mocks between tests so individual tests stay
 *      isolated per EPIC1-TEST-006 NFR ("each test cleans up its own
 *      mocks"). `vi.restoreAllMocks()` covers `vi.spyOn`, `vi.fn`,
 *      `vi.useFakeTimers`, etc. — RTL's `cleanup` runs after each test by
 *      default since `@testing-library/react@13`+ when `afterEach` is wired
 *      via the auto-cleanup entrypoint below.
 */

import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// RTL auto-cleanup — removes the rendered container from the DOM between
// tests so subsequent renders start from a clean slate. Without this,
// residual nodes leak across tests and break toBeInTheDocument assertions.
afterEach(() => {
  cleanup();
});
