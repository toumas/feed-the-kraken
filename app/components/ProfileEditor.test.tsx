import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileEditor } from "./ProfileEditor";

describe("ProfileEditor", () => {
  afterEach(() => {
    cleanup();
  });

  const defaultProps: {
    initialName: string;
    initialPhoto: string | null;
    onSave: (name: string, photo: string | null) => void;
  } = {
    initialName: "",
    initialPhoto: null,
    onSave: vi.fn(),
  };

  const renderEditor = (props = defaultProps) => {
    return render(
      <ProfileEditor.Root {...props}>
        <ProfileEditor.Photo />
        <ProfileEditor.Name />
        <ProfileEditor.Submit />
      </ProfileEditor.Root>,
    );
  };

  it("renders all components", () => {
    renderEditor();
    expect(
      screen.getByPlaceholderText("Enter your pirate name..."),
    ).toBeDefined();
    expect(screen.getByText("Save Profile")).toBeDefined();
    // Avatar placeholder or camera button should be visible
    expect(screen.getByTitle("Open Camera")).toBeDefined();
  });

  it("shows validation errors when saving with empty fields", () => {
    renderEditor();
    const saveButton = screen.getByText("Save Profile");
    fireEvent.click(saveButton);

    expect(screen.getByText("Please enter your name.")).toBeDefined();
    expect(screen.getByText("Please take a photo to continue.")).toBeDefined();
    expect(defaultProps.onSave).not.toHaveBeenCalled();
  });

  it("calls onSave when fields are valid", () => {
    const onSave = vi.fn();
    renderEditor({
      ...defaultProps,
      onSave,
      initialName: "Captain Jack",
      initialPhoto: "fake-photo-url",
    });

    const saveButton = screen.getByText("Save Profile");
    fireEvent.click(saveButton);

    expect(onSave).toHaveBeenCalledWith("Captain Jack", "fake-photo-url");
  });

  it("updates name input", () => {
    renderEditor();
    const input = screen.getByPlaceholderText("Enter your pirate name...");
    fireEvent.change(input, { target: { value: "Barbossa" } });
    expect((input as HTMLInputElement).value).toBe("Barbossa");
  });

  it("shows Android-compatible guidance when camera access is denied", async () => {
    const originalMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi
          .fn()
          .mockRejectedValue(
            new DOMException("Permission denied", "NotAllowedError"),
          ),
      },
    });

    renderEditor();
    fireEvent.click(screen.getByTitle("Open Camera"));

    await waitFor(() => {
      expect(
        screen.getByText(
          /Camera access denied\. Allow camera access.*Android: Settings → Apps/,
        ),
      ).toBeDefined();
    });
    expect(screen.queryByText(/On iOS/)).toBeNull();

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it("explains that HTTPS is required on an insecure origin", () => {
    const originalSecureContext = window.isSecureContext;
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: false,
    });

    renderEditor();
    fireEvent.click(screen.getByTitle("Open Camera"));

    expect(
      screen.getByText(
        "Camera access requires a secure HTTPS connection. Open this page using an HTTPS URL and try again.",
      ),
    ).toBeDefined();

    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: originalSecureContext,
    });
  });
});
