- A `node-server` project whose program opens a second, lower port keeps the preview on its own port.
  Before, the second port took the preview; opened together with the project's, it also kept `run().ready`
  from settling.
