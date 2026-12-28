- `session.previews` lists the open ports of a project (`snapshot()`, `subscribe(listener)`, entries as
  `run().ready` gives one), so a host picks the page beside an API; the README names the two plans that list one.
- `run().ready` is the first port that answers: each port is asked on its own. Before, only the first of the list
  was, so a server that does not answer made `ready` time out beside one that does.
- Servers of one command in several processes (an API that starts Vite or Next as a child) are all in the list of
  previews. Before, the process started last hid the ports of the others.
