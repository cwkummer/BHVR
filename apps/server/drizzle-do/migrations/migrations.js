import m0000 from "./0000_long_lifeguard.sql";
import m0001 from "./0001_known_jocasta.sql";
import m0002 from "./0002_fresh_crystal.sql";
import m0003 from "./0003_famous_phantom_reporter.sql";
import m0004 from "./0004_sudden_talisman.sql";
import m0005 from "./0005_outstanding_northstar.sql";
import journal from "./meta/_journal.json";

export default {
  journal,
  migrations: {
    m0000,
    m0001,
    m0002,
    m0003,
    m0004,
    m0005,
  },
};
