import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { FlyoverApp } from "@/components/flyover-app";
import "./styles.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing #root");
}

createRoot(root).render(
  <StrictMode>
    <FlyoverApp />
  </StrictMode>,
);
