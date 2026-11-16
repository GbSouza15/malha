import "./notch.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { locale } from "../lib/i18n";
import { Notch } from "./Notch";

document.documentElement.lang = locale();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Notch />
  </StrictMode>,
);
