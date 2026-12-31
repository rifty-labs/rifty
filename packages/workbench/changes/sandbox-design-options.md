- A resize in flight when a terminal command exits now rejects with
  `ClosedHandleError`. The open terminal can accept the new size after the run.
