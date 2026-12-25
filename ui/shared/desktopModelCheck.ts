const providerCodes = [
  "desktop_model_ready",
  "desktop_model_tools_unverified",
  "desktop_model_image_rejected",
  "desktop_model_image_unverified",
  "desktop_model_target_unverified",
  "desktop_model_confirmation_unverified",
  "desktop_model_responses_unavailable",
  "desktop_model_endpoint_unverified",
  "desktop_model_check_unavailable",
  "model_authentication",
  "model_rate_limit",
  "model_timeout"
] as const;

export type DesktopModelCode = (typeof providerCodes)[number];
export type DesktopModelCheckResult =
  | DesktopModelCode
  | "login_required"
  | "permission_denied"
  | "check_rate_limited"
  | "check_not_found";

export function isDesktopModelCode(value: unknown): value is DesktopModelCode {
  return typeof value === "string" && (providerCodes as readonly string[]).includes(value);
}

export function desktopModelErrorKey(code: unknown) {
  return isDesktopModelCode(code) &&
    code !== "desktop_model_ready" &&
    code !== "desktop_model_endpoint_unverified" &&
    code !== "desktop_model_target_unverified" &&
    code !== "desktop_model_confirmation_unverified"
    ? `RightPanel.DesktopModelCheck.${code}`
    : "";
}
