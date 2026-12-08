/**
 * Klipper/Moonraker Client for OrcaSlicerAddon
 * 
 * Provides upload and control functionality for Klipper-based printers (K2 Plus, etc.)
 * Compatible with Moonraker API
 * 
 * @module klipper-client
 */

'use strict';

const axios = require('axios');
const fs = require('fs');
const net = require('net');
const path = require('path');
const FormData = require('form-data');

/**
 * Klipper/Moonraker Client
 */
class KlipperClient {
  /**
   * @param {Object} config - Configuration
   * @param {string} config.host - Printer hostname or IP (e.g., "k2plus.local" or "192.168.1.100")
   * @param {number} [config.port=7125] - Moonraker port
   * @param {string} [config.apiKey] - API Key for authentication
   * @param {boolean} [config.ssl=false] - Use HTTPS
   * @param {number} [config.timeout=30000] - Request timeout in ms
   */
  constructor(config) {
    if (!config || typeof config.host !== 'string' || !config.host.trim()) {
      throw new Error('KlipperClient: host is required');
    }

    const port = config.port ?? 7125;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('KlipperClient: port must be an integer between 1 and 65535');
    }

    const timeout = config.timeout ?? 30000;
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 0) {
      throw new Error('KlipperClient: timeout must be a non-negative number');
    }

    this.host = config.host.trim();
    this.port = port;
    this.apiKey = config.apiKey || '';
    this.ssl = Boolean(config.ssl);
    this.timeout = timeout;

    const urlHost = net.isIPv6(this.host) ? `[${this.host}]` : this.host;
    this.baseURL = `${this.ssl ? 'https' : 'http'}://${urlHost}:${this.port}`;
    
    this.axios = axios.create({
      baseURL: this.baseURL,
      timeout: this.timeout,
      headers: this.apiKey ? { 'X-Api-Key': this.apiKey } : {}
    });
  }

  _extractErrorMessage(error) {
    const serverErr = error?.response?.data?.error;
    const serverMsg = typeof serverErr === 'string'
      ? serverErr
      : (serverErr && typeof serverErr.message === 'string' ? serverErr.message : null);
    if (serverMsg && error?.message && !error.message.includes(serverMsg)) {
      return `${error.message}: ${serverMsg}`;
    }
    return error?.message || String(error);
  }

  _assertMoonrakerResult(response, endpoint) {
    const data = response?.data;
    if (data && data.error) {
      const msg = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
      throw new Error(`Moonraker ${endpoint} error: ${msg}`);
    }
    if (!data || data.result === undefined || data.result === null) {
      throw new Error(`Invalid response from Moonraker ${endpoint}`);
    }
    return data.result;
  }

  /**
   * Test connection to Moonraker
   * @returns {Promise<Object>} Version info
   */
  async test() {
    try {
      const response = await this.axios.get('/api/version');
      const result = this._assertMoonrakerResult(response, '/api/version');
      return {
        success: true,
        version: result.version,
        klippy_connected: result.klippy_connected,
        klippy_state: result.klippy_state
      };
    } catch (error) {
      return {
        success: false,
        error: this._extractErrorMessage(error)
      };
    }
  }

  /**
   * Get printer status
   * @returns {Promise<Object>} Printer status
   */
  async getStatus() {
    try {
      const response = await this.axios.get('/api/printer/objects/query', {
        params: {
          heater_bed: '',
          extruder: '',
          print_stats: '',
          toolhead: ''
        }
      });
      
      const result = this._assertMoonrakerResult(response, '/api/printer/objects/query');
      const status = result.status;
      if (!status || typeof status !== 'object') {
        throw new Error('Invalid printer status payload from Moonraker');
      }
      
      return {
        success: true,
        bed: {
          temperature: status.heater_bed?.temperature ?? 0,
          target: status.heater_bed?.target ?? 0
        },
        extruder: {
          temperature: status.extruder?.temperature ?? 0,
          target: status.extruder?.target ?? 0
        },
        print: {
          state: status.print_stats?.state || 'unknown',
          filename: status.print_stats?.filename || '',
          duration: status.print_stats?.print_duration ?? 0,
          progress: status.print_stats?.progress ?? 0
        },
        position: {
          x: status.toolhead?.position?.[0] ?? 0,
          y: status.toolhead?.position?.[1] ?? 0,
          z: status.toolhead?.position?.[2] ?? 0
        }
      };
    } catch (error) {
      return {
        success: false,
        error: this._extractErrorMessage(error)
      };
    }
  }

  /**
   * List files on printer
   * @param {string} [root='gcodes'] - Root directory
   * @returns {Promise<Object>} File list
   */
  async listFiles(root = 'gcodes') {
    try {
      const response = await this.axios.get('/api/server/files/list', {
        params: { root }
      });
      
      const result = this._assertMoonrakerResult(response, '/api/server/files/list');
      return {
        success: true,
        files: Array.isArray(result) ? result : []
      };
    } catch (error) {
      return {
        success: false,
        error: this._extractErrorMessage(error)
      };
    }
  }

  /**
   * Upload GCode file to printer
   * @param {string} filePath - Path to local GCode file
   * @param {Object} [options] - Upload options
   * @param {string} [options.filename] - Remote filename (defaults to local filename)
   * @param {boolean} [options.select=false] - Select file after upload
   * @param {boolean} [options.print=false] - Start printing after upload
   * @param {Function} [options.onProgress] - Progress callback (progress) => {}
   * @returns {Promise<Object>} Upload result
   */
  async uploadFile(filePath, options = {}) {
    const opts = options || {};
    let fileStream = null;
    try {
      if (!filePath || typeof filePath !== 'string') {
        throw new Error('filePath is required');
      }

      // Validate file exists and is a regular file
      let stat;
      try {
        stat = fs.statSync(filePath);
      } catch (_) {
        throw new Error(`File not found: ${filePath}`);
      }
      if (!stat.isFile()) {
        throw new Error(`Path is not a file: ${filePath}`);
      }

      // Validate it's a .gcode file
      if (!filePath.toLowerCase().endsWith('.gcode')) {
        throw new Error('Only .gcode files are supported for Klipper');
      }

      const filename = opts.filename || path.basename(filePath);
      const form = new FormData();
      fileStream = fs.createReadStream(filePath);
      fileStream.on('error', () => {
        // Handled by axios / outer try-catch; prevent unhandled stream error event
      });
      
      form.append('file', fileStream, {
        filename: filename,
        contentType: 'application/octet-stream',
        knownLength: stat.size
      });
      
      if (opts.select) {
        form.append('select', 'true');
      }
      
      if (opts.print) {
        form.append('print', 'true');
      }

      const response = await this.axios.post('/api/files/local', form, {
        headers: {
          ...form.getHeaders(),
          ...(this.apiKey ? { 'X-Api-Key': this.apiKey } : {})
        },
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        onUploadProgress: (progressEvent) => {
          if (typeof opts.onProgress === 'function' && progressEvent.total) {
            const progress = {
              loaded: progressEvent.loaded,
              total: progressEvent.total,
              percentage: Math.round((progressEvent.loaded / progressEvent.total) * 100)
            };
            opts.onProgress(progress);
          }
        }
      });

      const result = this._assertMoonrakerResult(response, '/api/files/local');
      return {
        success: true,
        filename: result.item?.path || filename,
        print_started: Boolean(result.print_started)
      };
    } catch (error) {
      return {
        success: false,
        error: this._extractErrorMessage(error),
        details: error.response?.data
      };
    } finally {
      if (fileStream && !fileStream.destroyed) {
        fileStream.destroy();
      }
    }
  }

  /**
   * Start printing a file
   * @param {string} filename - Filename to print
   * @returns {Promise<Object>} Result
   */
  async startPrint(filename) {
    try {
      if (!filename || typeof filename !== 'string') {
        throw new Error('filename is required');
      }
      const response = await this.axios.post('/api/printer/print/start', {
        filename: filename
      });
      if (response?.data?.error) {
        this._assertMoonrakerResult(response, '/api/printer/print/start');
      }
      
      return {
        success: true,
        filename: filename
      };
    } catch (error) {
      return {
        success: false,
        error: this._extractErrorMessage(error)
      };
    }
  }

  /**
   * Pause current print
   * @returns {Promise<Object>} Result
   */
  async pausePrint() {
    try {
      const response = await this.axios.post('/api/printer/print/pause');
      if (response?.data?.error) {
        this._assertMoonrakerResult(response, '/api/printer/print/pause');
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: this._extractErrorMessage(error) };
    }
  }

  /**
   * Resume current print
   * @returns {Promise<Object>} Result
   */
  async resumePrint() {
    try {
      const response = await this.axios.post('/api/printer/print/resume');
      if (response?.data?.error) {
        this._assertMoonrakerResult(response, '/api/printer/print/resume');
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: this._extractErrorMessage(error) };
    }
  }

  /**
   * Cancel current print
   * @returns {Promise<Object>} Result
   */
  async cancelPrint() {
    try {
      const response = await this.axios.post('/api/printer/print/cancel');
      if (response?.data?.error) {
        this._assertMoonrakerResult(response, '/api/printer/print/cancel');
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: this._extractErrorMessage(error) };
    }
  }

  /**
   * Delete a file from printer
   * @param {string} filename - Filename to delete
   * @returns {Promise<Object>} Result
   */
  async deleteFile(filename) {
    try {
      if (!filename || typeof filename !== 'string') {
        throw new Error('filename is required');
      }
      const normalized = filename.replace(/^\/+/, '');
      if (!normalized) {
        throw new Error('filename is required');
      }
      const encodedPath = normalized.split('/').map(encodeURIComponent).join('/');
      const response = await this.axios.delete(`/api/server/files/gcodes/${encodedPath}`);
      if (response?.data?.error) {
        this._assertMoonrakerResult(response, '/api/server/files/gcodes');
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: this._extractErrorMessage(error) };
    }
  }

  /**
   * Get file metadata
   * @param {string} filename - Filename
   * @returns {Promise<Object>} Metadata
   */
  async getMetadata(filename) {
    try {
      if (!filename || typeof filename !== 'string') {
        throw new Error('filename is required');
      }
      const response = await this.axios.get('/api/server/files/metadata', {
        params: { filename }
      });
      
      const result = this._assertMoonrakerResult(response, '/api/server/files/metadata');
      return {
        success: true,
        metadata: result
      };
    } catch (error) {
      return {
        success: false,
        error: this._extractErrorMessage(error)
      };
    }
  }
}

module.exports = KlipperClient;

