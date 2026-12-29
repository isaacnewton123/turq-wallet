import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusBanner } from "../../components/status-banner";

describe("Pulse StatusBanner", () => {
  it("renders alert role and assertive live region for tone='alert'", () => {
    const html = renderToStaticMarkup(
      createElement(StatusBanner, { tone: "alert" }, "Unable to reach Turq backend"),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-live="assertive"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain("Unable to reach Turq backend");
  });

  it("renders status role and polite live region for tone='status'", () => {
    const html = renderToStaticMarkup(
      createElement(StatusBanner, { tone: "status" }, "Depositing XLM"),
    );
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-atomic="true"');
    expect(html).toContain("Depositing XLM");
  });
});
