- `bcrypt`'s `hash`, `hashSync`, `compare` and `compareSync` take a `Buffer`, as native `bcrypt` does: its bytes as they are,
  a raw digest too, with native's hashes. They threw `Illegal arguments: object, string`. The install artifact identity
  changes: a tree or snapshot an earlier rifty installed is installed anew.
