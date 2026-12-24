### Changed

- COI: a read of the pipe to a `node` child's stdin takes every write that is there, up to its length, as read(2) does; before, one write a read. 12,000 small writes to a child take about 30 % less time. Not yet through `sh`: its input still goes one write a read.
