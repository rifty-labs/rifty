// npm as a child whose output is the program's own: a file, where the line redirects it.
require('node:child_process').spawn('npm', ['test'], { stdio: 'inherit' });
