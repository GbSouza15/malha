import "@xyflow/react/dist/style.css";
import "./styles.css";
import "./look-ascii.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { locale } from "./lib/i18n";

document.documentElement.lang = locale();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
