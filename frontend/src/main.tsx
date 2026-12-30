import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "@fontsource-variable/manrope";

import { App } from "./App";
import { ResetPassword } from "./auth/ResetPassword";
import { takeResetToken } from "./auth/resetLink";
import { legacyFeatures } from "./features";
import { Trainer } from "./trainer/Trainer";
import "./styles.css";

const root = document.getElementById("root");

if (root === null) {
  throw new Error("Root element is missing");
}

// Before rendering: the token leaves the address bar once, and the reset page
// never starts the app with its third-party scripts.
const resetToken = takeResetToken();

createRoot(root).render(
  <StrictMode>
    {resetToken !== undefined ? (
      <ResetPassword token={resetToken} />
    ) : legacyFeatures && window.location.pathname === "/trainer" ? (
      <Trainer />
    ) : (
      <App />
    )}
  </StrictMode>,
);
