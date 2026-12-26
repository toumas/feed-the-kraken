import { vi } from "vitest";
import "@testing-library/jest-dom";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
  }),
  useParams: () => ({ lng: "en" }),
  usePathname: () => "",
}));

vi.mock("next/image", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: Mocking component props
  default: ({ src, alt, ...props }: any) => {
    // biome-ignore lint/performance/noImgElement: Mocking next/image
    return <img src={src} alt={alt} {...props} />;
  },
}));
