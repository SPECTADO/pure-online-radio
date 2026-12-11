// The whole public player: one ES module that defines <spectado-player>. The station's player page (index.html) and
// every embed on another website load this same file (/embed/player.js).
import { definePlayer } from "./ui/player";

definePlayer();
