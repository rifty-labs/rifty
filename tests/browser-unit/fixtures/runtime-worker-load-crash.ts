// A runtime Worker whose module throws as it loads: its host owns that crash (runtime-host-worker-error-containment).
throw new Error('runtime-host-load-crash');
