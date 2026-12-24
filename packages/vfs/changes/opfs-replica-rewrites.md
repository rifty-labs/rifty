- Fixed: OPFS storage of a Workbench rewrote the whole project tree at every 64th save, however small
  the save. It now writes the tree when replaced and deleted files take as much as it does (at least
  4 MiB), after 256 saves, or to repair a failed save. A small save still goes on when the disk has no
  room for the tree; a save the disk refuses can be reported up to 1 s later. Stored projects open as before (ADR-0425).
