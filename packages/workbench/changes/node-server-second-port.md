- A `node-server` project whose program opens a second, lower port keeps the preview on its own port,
  and `run().ready` comes. Before, the second port took the preview and `ready` never settled.
