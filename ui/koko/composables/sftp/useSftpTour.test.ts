import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSftpTour } from "./useSftpTour";

const driverMock = vi.fn();
const hasVisibleSftpTourTargetsMock = vi.fn();
const visibleSftpTourTargetsMock = vi.fn();
const buildSftpTourStepsMock = vi.fn();

vi.mock("driver.js", () => ({
  driver: (...args: unknown[]) => driverMock(...args)
}));

vi.mock("#koko/utils/sftpTour", () => ({
  SFTP_TOUR_STORAGE_KEY: "koko:sftp-tour:v3",
  hasVisibleSftpTourTargets: (...args: unknown[]) => hasVisibleSftpTourTargetsMock(...args),
  visibleSftpTourTargets: (...args: unknown[]) => visibleSftpTourTargetsMock(...args),
  buildSftpTourSteps: (...args: unknown[]) => buildSftpTourStepsMock(...args)
}));

vi.mock("~/composables/useWorkspaceTour", () => ({
  isWorkspaceTourActive: () => false
}));

describe("useSftpTour", () => {
  const drive = vi.fn();
  const destroy = vi.fn();
  const storage = new Map<string, string>();
  const fakeRoot = {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  } as unknown as Element;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    storage.clear();
    vi.stubGlobal("useI18n", () => ({ t: (key: string) => key }));
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key)
    });
    hasVisibleSftpTourTargetsMock.mockReturnValue(true);
    visibleSftpTourTargetsMock.mockReturnValue(["workspace", "remote-connect", "transfer-center"]);
    buildSftpTourStepsMock.mockReturnValue([{ popover: { title: "step-1" } }]);
    driverMock.mockImplementation((config: { onDestroyed?: () => void }) => ({
      drive,
      destroy: () => {
        destroy();
        config.onDestroyed?.();
      }
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("disables interaction on highlighted targets so modals cannot open behind the tour overlay", async () => {
    const tour = useSftpTour({ mode: () => "global", root: () => fakeRoot });

    const started = await tour.start();

    expect(started).toBe(true);
    expect(driverMock).toHaveBeenCalledWith(expect.objectContaining({ disableActiveInteraction: true }));
    expect(drive).toHaveBeenCalledOnce();

    tour.destroy();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("does not start the tour while a workspace modal is open", async () => {
    let modalOpen = true;
    const tour = useSftpTour({
      mode: () => "global",
      root: () => fakeRoot,
      blocked: () => modalOpen
    });

    tour.scheduleOnce();
    await vi.advanceTimersByTimeAsync(2000);
    expect(driverMock).not.toHaveBeenCalled();

    expect(await tour.start()).toBe(false);
    expect(driverMock).not.toHaveBeenCalled();

    modalOpen = false;
    expect(await tour.start()).toBe(true);
    expect(drive).toHaveBeenCalledOnce();

    tour.destroy();
  });

  it("aborts a pending tour start when a modal opens before targets become ready", async () => {
    let modalOpen = false;
    hasVisibleSftpTourTargetsMock.mockReturnValue(false);
    const tour = useSftpTour({
      mode: () => "global",
      root: () => fakeRoot,
      blocked: () => modalOpen
    });

    const pending = tour.start();
    await vi.advanceTimersByTimeAsync(100);

    modalOpen = true;
    hasVisibleSftpTourTargetsMock.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(100);

    expect(await pending).toBe(false);
    expect(driverMock).not.toHaveBeenCalled();
    tour.destroy();
  });
});
