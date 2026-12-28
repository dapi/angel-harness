// The transport is private to the locally signed Apple Silicon pilot.
#define SERVICE_ID "ru.angelagency.angel.keychain"
#define PILOT_CERT " and certificate leaf = H\"8F887096C1726D1718AECA24D72E606851C98D7E\""
#define CLIENT_REQUIREMENT "identifier \"ru.angelagency.angel\"" PILOT_CERT
#define SERVICE_REQUIREMENT "identifier \"" SERVICE_ID "\"" PILOT_CERT
#define MAX_RECORD 65536
