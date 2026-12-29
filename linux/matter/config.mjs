// Load before @matter/main. Settings on p8 must never control runtime options.
import {config} from "@matter/nodejs/config";
import {join} from "node:path";
config.defaultStoragePath = join(process.env.HOME, "matter");
config.loadProcessArgv = false;
config.loadProcessEnv = false;
config.loadConfigFile = false;
config.trapProcessSignals = false;
