import React from "react";
import ReactDOM from "react-dom/client";
import { AnnotateBar } from "./AnnotateBar";
import { AnnotateCanvas } from "./AnnotateCanvas";
import "../camera/camera.css";

// একই পেজ: "?bar" হলে টুলবার, নইলে আঁকার পর্দা
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{location.search.includes("bar") ? <AnnotateBar /> : <AnnotateCanvas />}</React.StrictMode>,
);
