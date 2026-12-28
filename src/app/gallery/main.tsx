import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../theme.css";
import { Gallery } from "./Gallery.tsx";

const root = document.getElementById("gallery");
if (!root) throw new Error("no #gallery in index.html");
createRoot(root).render(
  <StrictMode>
    <Gallery />
  </StrictMode>,
);
