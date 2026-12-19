import m0000 from "./0000_gray_dormammu.sql";
import m0001 from "./0001_sour_dazzler.sql";
import m0002 from "./0002_tired_whistler.sql";
import journal from "./meta/_journal.json";

export default {
  journal,
  migrations: {
    m0000,
    m0001,
    m0002,
  },
};
