// Side-effect import: mask API keys in every console line as early as possible in startup.
import { installConsoleMask } from "./maskSecrets.js";

installConsoleMask();
