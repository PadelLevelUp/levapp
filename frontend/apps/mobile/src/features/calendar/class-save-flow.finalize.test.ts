import { describe, expect, it, vi } from "vitest";

import { finalizeClassEdit } from "./class-save-flow";

/**
 * classes.edit rule 11 (PAD-941): once the class screen sends an edit, the coach is told the truth —
 * "Aula atualizada" only on the server's success, an error on any failure, never both and never neither.
 */
function harness(save: () => Promise<unknown>, clash: string | null = null) {
  const ui = { saved: vi.fn(), busy: vi.fn(), failed: vi.fn() };
  const run = () => finalizeClassEdit({ save, busy: () => clash, ui });
  return { ui, run };
}

describe("finalizeClassEdit", () => {
  it("[CLASSES-EDIT-25] a save the server answers with success says saved, and nothing else", async () => {
    const { ui, run } = harness(async () => ({ id: 7 }));
    await expect(run()).resolves.toBe("saved");
    expect(ui.saved).toHaveBeenCalledTimes(1);
    expect(ui.failed).not.toHaveBeenCalled();
    expect(ui.busy).not.toHaveBeenCalled();
  });

  it("[CLASSES-EDIT-25] a save the server refuses shows an error and never success", async () => {
    const { ui, run } = harness(async () => {
      throw Object.assign(new Error("Request failed with status code 400"), { response: { status: 400 } });
    });
    await expect(run()).resolves.toBe("failed");
    expect(ui.failed).toHaveBeenCalledTimes(1);
    expect(ui.saved).not.toHaveBeenCalled();
  });

  it("[CLASSES-EDIT-25] a save with no answer (offline, timeout) shows an error and never success", async () => {
    const { ui, run } = harness(async () => {
      throw new Error("Network Error");
    });
    await expect(run()).resolves.toBe("failed");
    expect(ui.failed).toHaveBeenCalledTimes(1);
    expect(ui.saved).not.toHaveBeenCalled();
  });

  it("[CLASSES-EDIT-25] a same-hour clash is named instead of the generic error, and is not a success", async () => {
    const { ui, run } = harness(async () => {
      throw new Error("409");
    }, "Ana is at 09:00 elsewhere");
    await expect(run()).resolves.toBe("busy");
    expect(ui.busy).toHaveBeenCalledWith("Ana is at 09:00 elsewhere");
    expect(ui.saved).not.toHaveBeenCalled();
    expect(ui.failed).not.toHaveBeenCalled();
  });
});
