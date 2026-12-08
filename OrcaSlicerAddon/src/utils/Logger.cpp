#include "Logger.hpp"

#include <cstdlib>
#include <ctime>
#include <iostream>
#include <iomanip>
#include <chrono>
#include <sstream>
#include <mutex>
#include <atomic>
#include <map>
#include <algorithm>
#include <cctype>

namespace OrcaSlicerCli {

/**
 * @brief Private implementation for Logger
 */
class Logger::Impl {
public:
    std::atomic<LogLevel> min_level{LogLevel::Info};
    std::ostream* output_stream = &std::cout;
    bool timestamp_enabled = true;
    bool color_enabled = true;
    mutable std::mutex log_mutex;

    // ANSI color codes
    static const std::map<LogLevel, std::string> color_codes;
    static const std::string reset_code;

    void writeLog(LogLevel level, const std::string& message) {
        if (level < min_level.load(std::memory_order_relaxed)) {
            return;
        }

        std::lock_guard<std::mutex> lock(log_mutex);

        std::ostringstream log_line;

        // Add timestamp
        if (timestamp_enabled) {
            auto now = std::chrono::system_clock::now();
            auto time_t = std::chrono::system_clock::to_time_t(now);
            auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                now.time_since_epoch()) % 1000;

            std::tm tm_buf{};
#ifdef _WIN32
            if (localtime_s(&tm_buf, &time_t) == 0) {
                log_line << std::put_time(&tm_buf, "%Y-%m-%d %H:%M:%S");
                log_line << "." << std::setfill('0') << std::setw(3) << ms.count();
                log_line << " ";
            }
#else
            if (localtime_r(&time_t, &tm_buf) != nullptr) {
                log_line << std::put_time(&tm_buf, "%Y-%m-%d %H:%M:%S");
                log_line << "." << std::setfill('0') << std::setw(3) << ms.count();
                log_line << " ";
            }
#endif
        }

        // Add color code
        if (color_enabled && isTerminal()) {
            auto color_it = color_codes.find(level);
            if (color_it != color_codes.end()) {
                log_line << color_it->second;
            }
        }

        // Add level
        log_line << "[" << std::setw(7) << levelToString(level) << "]";

        // Reset color
        if (color_enabled && isTerminal()) {
            log_line << reset_code;
        }

        log_line << " " << message << std::endl;

        *output_stream << log_line.str();
        output_stream->flush();
    }

    bool isTerminal() const {
        // Simple check if output is a terminal
        return output_stream == &std::cout || output_stream == &std::cerr;
    }

    static std::string levelToString(LogLevel level) {
        switch (level) {
            case LogLevel::Debug:   return "DEBUG";
            case LogLevel::Info:    return "INFO";
            case LogLevel::Warning: return "WARNING";
            case LogLevel::Error:   return "ERROR";
            case LogLevel::Fatal:   return "FATAL";
            default:                return "UNKNOWN";
        }
    }

    static LogLevel stringToLevel(const std::string& level_str) {
        std::string upper_str = level_str;
        std::transform(upper_str.begin(), upper_str.end(), upper_str.begin(),
                       [](unsigned char c) { return static_cast<char>(std::toupper(c)); });

        if (upper_str == "DEBUG") return LogLevel::Debug;
        if (upper_str == "INFO") return LogLevel::Info;
        if (upper_str == "WARNING" || upper_str == "WARN") return LogLevel::Warning;
        if (upper_str == "ERROR") return LogLevel::Error;
        if (upper_str == "FATAL") return LogLevel::Fatal;

        return LogLevel::Debug; // Default
    }
};

// Color code definitions
const std::map<LogLevel, std::string> Logger::Impl::color_codes = {
    {LogLevel::Debug,   "\033[36m"},  // Cyan
    {LogLevel::Info,    "\033[32m"},  // Green
    {LogLevel::Warning, "\033[33m"},  // Yellow
    {LogLevel::Error,   "\033[31m"},  // Red
    {LogLevel::Fatal,   "\033[35m"}   // Magenta
};

const std::string Logger::Impl::reset_code = "\033[0m";

// Logger implementation

Logger::Logger() : m_impl(std::make_unique<Impl>()) {
    // Allow overriding log level via ORCACLI_LOG_LEVEL env var (e.g. "debug", "5")
    if (const char* lvl = std::getenv("ORCACLI_LOG_LEVEL")) {
        std::string s(lvl);
        for (auto& c : s) c = (char)std::toupper((unsigned char)c);
        if (s == "DEBUG" || s == "5" || s == "4") m_impl->min_level.store(LogLevel::Debug, std::memory_order_relaxed);
        else if (s == "INFO"    || s == "3") m_impl->min_level.store(LogLevel::Info, std::memory_order_relaxed);
        else if (s == "WARNING" || s == "WARN" || s == "2") m_impl->min_level.store(LogLevel::Warning, std::memory_order_relaxed);
        else if (s == "ERROR"   || s == "1") m_impl->min_level.store(LogLevel::Error, std::memory_order_relaxed);
        else if (s == "FATAL"   || s == "0") m_impl->min_level.store(LogLevel::Fatal, std::memory_order_relaxed);
    }
}

Logger::~Logger() = default;

Logger& Logger::getInstance() {
    static Logger instance;
    return instance;
}

void Logger::setLogLevel(LogLevel level) {
    m_impl->min_level.store(level, std::memory_order_relaxed);
}

LogLevel Logger::getLogLevel() const {
    return m_impl->min_level.load(std::memory_order_relaxed);
}

void Logger::setOutputStream(std::ostream& stream) {
    std::lock_guard<std::mutex> lock(m_impl->log_mutex);
    m_impl->output_stream = &stream;
}

void Logger::setTimestampEnabled(bool enable) {
    std::lock_guard<std::mutex> lock(m_impl->log_mutex);
    m_impl->timestamp_enabled = enable;
}

void Logger::setColorEnabled(bool enable) {
    std::lock_guard<std::mutex> lock(m_impl->log_mutex);
    m_impl->color_enabled = enable;
}

void Logger::debug(const std::string& message) {
    log(LogLevel::Debug, message);
}

void Logger::info(const std::string& message) {
    log(LogLevel::Info, message);
}

void Logger::warning(const std::string& message) {
    log(LogLevel::Warning, message);
}

void Logger::error(const std::string& message) {
    log(LogLevel::Error, message);
}

void Logger::fatal(const std::string& message) {
    log(LogLevel::Fatal, message);
}

void Logger::log(LogLevel level, const std::string& message) {
    m_impl->writeLog(level, message);
}

std::string Logger::levelToString(LogLevel level) {
    return Impl::levelToString(level);
}

LogLevel Logger::stringToLevel(const std::string& level_str) {
    return Impl::stringToLevel(level_str);
}

} // namespace OrcaSlicerCli
