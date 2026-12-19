import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import SettingsPage from "./SettingsPage";
import { getOAuthStartUrl } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: vi.fn() }));
vi.mock("@/lib/api", () => ({
  connectCrmIntegration: vi.fn(),
  disconnectIntegration: vi.fn(),
  getBriefingJobEvents: vi.fn().mockResolvedValue([]),
  getIntegrationsDiagnostics: vi.fn().mockResolvedValue({ integrations: [] }),
  getOAuthStartUrl: vi.fn(),
  getProfileSettings: vi.fn().mockResolvedValue({ phone: null }),
  getSettings: vi.fn().mockResolvedValue(null),
  getSystemHealth: vi.fn().mockResolvedValue(null),
  testIntegration: vi.fn(),
  updateProfileSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

const CurrentSearch = () => <output data-testid="search">{useLocation().search}</output>;

function renderSettings(search = "") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/dashboard/settings${search}`]}>
        <SettingsPage />
        <CurrentSearch />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("SettingsPage integrations", () => {
  beforeEach(() => {
    vi.mocked(useAuth).mockReturnValue({ emailVerified: true } as ReturnType<typeof useAuth>);
  });
  afterEach(() => {
    vi.mocked(getOAuthStartUrl).mockReset();
  });

  it("opens on the schedule tab on a normal visit", () => {
    renderSettings();
    expect(screen.getByText("Morning Briefing")).toBeInTheDocument();
  });

  it("shows the success message on the integrations tab and clears the query string", async () => {
    renderSettings("?provider=crm&connected=1");
    expect(screen.getByText("HubSpot connected.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("search")).toBeEmptyDOMElement());
    expect(screen.getByText("HubSpot connected.")).toBeInTheDocument();
  });

  it("explains a known error", () => {
    renderSettings("?provider=crm&connected=0&error=access_denied");
    expect(screen.getByText("Could not connect HubSpot: access was not granted.")).toBeInTheDocument();
  });

  it("never shows raw text from the URL", () => {
    renderSettings("?provider=slack&connected=0&error=Call+555-0100");
    expect(screen.getByText("Could not connect Slack: something went wrong. Please try again.")).toBeInTheDocument();
    expect(screen.queryByText(/555/)).not.toBeInTheDocument();
  });

  it("starts the HubSpot sign-in from the HubSpot card", async () => {
    vi.mocked(getOAuthStartUrl).mockRejectedValue(new Error("HubSpot is not configured"));
    renderSettings("?provider=crm&connected=0");
    const card = screen.getByText("HubSpot").closest(".card-surface") as HTMLElement;
    fireEvent.click(Array.from(card.querySelectorAll("button")).find((b) => b.textContent === "Connect")!);
    expect(await screen.findByText("HubSpot is not configured")).toBeInTheDocument();
    expect(getOAuthStartUrl).toHaveBeenCalledWith("hubspot");
  });

  it("keeps the private token form behind Advanced, with a warning about its reach", () => {
    renderSettings("?provider=crm&connected=1");
    expect(screen.queryByPlaceholderText(/pat-na1/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /advanced/i }));
    expect(screen.getByPlaceholderText(/pat-na1/)).toBeInTheDocument();
    expect(screen.getByText(/every open deal in the portal/)).toBeInTheDocument();
  });
});
