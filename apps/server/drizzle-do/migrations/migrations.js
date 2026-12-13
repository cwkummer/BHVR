import m0000 from "./0000_slippery_doctor_strange.sql";
import m0001 from "./0001_chunky_colonel_america.sql";
import m0002 from "./0002_lying_elektra.sql";
import m0003 from "./0003_sleepy_nova.sql";
import m0004 from "./0004_without_rowid.sql";
import m0005 from "./0005_items.sql";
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
