import React from "react";
import ReactDOM from "react-dom/client";
import { AreaPicker, AreaFrame } from "./AreaPicker";
import "../camera/camera.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {location.search.includes("frame") ? <AreaFrame /> : <AreaPicker />}
  </React.StrictMode>,
);
