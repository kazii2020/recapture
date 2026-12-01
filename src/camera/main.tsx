import React from "react";
import ReactDOM from "react-dom/client";
import { CameraBubble } from "./CameraBubble";
import "./camera.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <CameraBubble />
  </React.StrictMode>,
);
