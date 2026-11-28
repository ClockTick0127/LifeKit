import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import Memo from "./Memo";
import "./styles.css";
const isMemo =
  new URLSearchParams(window.location.search).get("view") === "memo";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{isMemo ? <Memo /> : <App />}</React.StrictMode>,
);
