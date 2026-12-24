### Changed

- COI: a read of a piped stdin takes every write that is there, up to its length, as read(2) does; before, one write a read, so 12,000 small writes to a child took about a second longer.
