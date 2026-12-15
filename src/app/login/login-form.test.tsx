import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LoginForm from "./login-form";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/actions/login", () => ({ login: vi.fn() }));
vi.mock("@/actions/invitation-login", () => ({ loginForInvitation: vi.fn() }));

describe("mobile return to the Google login page", () => {
    let frames: FrameRequestCallback[];
    beforeEach(() => {
        vi.clearAllMocks();
        frames = [];
        vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
        vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    it("refreshes a restored page once, without following a client-supplied redirect", () => {
        render(<LoginForm googleButton={<button>Google</button>} />);
        act(() => {
            window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
            expect(frames).toHaveLength(0);
            window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
            window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
            expect(frames).toHaveLength(1);
            frames[0](0);
        });
        expect(router.refresh).toHaveBeenCalledTimes(1);
    });

    it("refreshes when a phone returns to the previously hidden tab", () => {
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
        render(<LoginForm googleButton={<button>Google</button>} />);
        act(() => {
            visibility.mockReturnValue("hidden");
            document.dispatchEvent(new Event("visibilitychange"));
            expect(frames).toHaveLength(0);
            visibility.mockReturnValue("visible");
            document.dispatchEvent(new Event("visibilitychange"));
            expect(frames).toHaveLength(1);
            frames[0](0);
        });
        expect(router.refresh).toHaveBeenCalledTimes(1);
    });
});
