import "@testing-library/jest-dom/vitest";
import "./vitest.jsdom-gaps";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});
